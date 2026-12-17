import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { McpAppConnector, McpToolInfo } from '../shared/types.js';
import { loadDb, saveDb } from './storage.js';

interface ActiveMcpSession {
  connectorId: string;
  client: Client;
}

interface PendingOAuthSession {
  connectorId: string;
  codeVerifier: string;
  redirectUri: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource?: string;
  createdAt: number;
}

const activeSessions = new Map<string, ActiveMcpSession>();
const pendingOAuth = new Map<string, PendingOAuthSession>();

const GOOGLE_SCOPES: Record<string, string> = {
  'mcp-gmail':
    'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.compose openid email',
  'mcp-calendar':
    'https://www.googleapis.com/auth/calendar openid email',
  'mcp-drive':
    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file openid email',
  'mcp-google-docs':
    'https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/drive.file openid email',
  'mcp-google-sheets':
    'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file openid email',
};

function base64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(
    crypto.createHash('sha256').update(codeVerifier).digest(),
  );
  return { codeVerifier, codeChallenge };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function discoverProtectedResourceOAuth(mcpUrl: string): Promise<{
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported?: string[];
  requiresAuth?: boolean;
} | null> {
  const parsed = new URL(mcpUrl);
  const candidates = [
    `${parsed.origin}/.well-known/oauth-protected-resource${parsed.pathname}`,
    `${parsed.origin}/.well-known/oauth-protected-resource`,
  ];

  let requiresAuth = false;

  // Check 401 WWW-Authenticate resource_metadata if endpoint returns it
  try {
    const probe = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'jerry', version: '0.1.0' },
        },
      }),
    });
    if (probe.status === 401 || probe.status === 403) {
      requiresAuth = true;
    }
    const www = probe.headers.get('www-authenticate') || '';
    const m = www.match(/resource_metadata="([^"]+)"/i);
    if (m?.[1]) candidates.unshift(m[1]);
  } catch {
    // ignore probe network error
  }

  let prJson: {
    resource?: string;
    authorization_servers?: string[];
    scopes_supported?: string[];
  } | null = null;

  for (const wellKnownUrl of candidates) {
    try {
      const prRes = await fetch(wellKnownUrl);
      if (prRes.ok) {
        prJson = (await prRes.json()) as any;
        break;
      }
    } catch {
      // try next candidate
    }
  }

  const asBaseRaw = (
    prJson?.authorization_servers?.[0] || parsed.origin
  ).replace(/\/+$/, '');
  const asUrl = new URL(asBaseRaw);
  const asPath = asUrl.pathname === '/' ? '' : asUrl.pathname;

  // Support both root discovery and RFC 8414 path insertion (required by GitHub: /.well-known/oauth-authorization-server/login/oauth)
  const asCandidates = [
    `${asUrl.origin}/.well-known/oauth-authorization-server${asPath}`,
    `${asBaseRaw}/.well-known/oauth-authorization-server`,
    `${asUrl.origin}/.well-known/openid-configuration${asPath}`,
  ];

  let asMeta: {
    authorization_endpoint?: string;
    token_endpoint?: string;
    registration_endpoint?: string;
  } | null = null;

  for (const asMetaUrl of asCandidates) {
    try {
      const res = await fetch(asMetaUrl);
      if (res.ok) {
        asMeta = (await res.json()) as any;
        break;
      }
    } catch {
      // try next
    }
  }

  if (!asMeta?.authorization_endpoint || !asMeta?.token_endpoint) {
    return null;
  }

  return {
    resource: prJson?.resource || mcpUrl,
    authorizationEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
    registrationEndpoint: asMeta.registration_endpoint,
    scopesSupported: prJson?.scopes_supported,
    requiresAuth,
  };
}

export function formatMcpError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const idx = raw.indexOf('{');
  if (idx !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(idx)) as any;
      const text =
        parsed?.result?.content?.[0]?.text ||
        parsed?.error?.message ||
        parsed?.error_description;
      if (typeof text === 'string' && text.trim()) {
        return text.trim();
      }
    } catch {
      // fallback to truncated raw string
    }
  }
  return raw.length > 360 ? `${raw.slice(0, 360)}…` : raw;
}

export async function getValidOAuthToken(
  connectorId: string,
): Promise<string | undefined> {
  const db = loadDb();
  const auth = db.mcpOAuth?.[connectorId];
  if (!auth?.accessToken) return undefined;

  // Refresh if expired or within 60s of expiry
  if (
    auth.refreshToken &&
    auth.tokenEndpoint &&
    auth.clientId &&
    auth.expiresAt &&
    Date.now() > auth.expiresAt - 60_000
  ) {
    try {
      const form = new URLSearchParams();
      form.set('grant_type', 'refresh_token');
      form.set('refresh_token', auth.refreshToken);
      form.set('client_id', auth.clientId);
      if (auth.clientSecret) form.set('client_secret', auth.clientSecret);
      const res = await fetch(auth.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const json = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (res.ok && json.access_token) {
        auth.accessToken = json.access_token;
        if (json.expires_in) {
          auth.expiresAt = Date.now() + json.expires_in * 1000;
        }
        saveDb(db);
      }
    } catch {
      // continue with existing token if refresh fails transiently
    }
  }

  return auth.accessToken;
}

export async function connectLiveMcpWithToken(
  connector: McpAppConnector,
  accessToken?: string,
  customSecret?: { bearerToken?: string; customHeaders?: Record<string, string> },
): Promise<McpAppConnector> {
  const client = new Client(
    { name: 'jerry-mcp-client', version: '0.1.0' },
    { capabilities: {} },
  );

  const effectiveBearer = accessToken || customSecret?.bearerToken;
  const extraHeaders = customSecret?.customHeaders || {};
  const hasAnyAuth = Boolean(effectiveBearer || Object.keys(extraHeaders).length > 0);

  // Merge Authorization + custom headers cleanly without overwriting Content-Type / Accept / mcp-session-id
  const authedFetch: typeof fetch | undefined = hasAnyAuth
    ? (input, init) => {
        const merged = new Headers(init?.headers);
        if (effectiveBearer) {
          merged.set('Authorization', `Bearer ${effectiveBearer}`);
        }
        for (const [k, v] of Object.entries(extraHeaders)) {
          if (k.trim() && v !== undefined) merged.set(k.trim(), v);
        }
        return fetch(input, { ...init, headers: merged });
      }
    : undefined;

  try {
    if (connector.transport === 'streamable-http' && connector.mcpUrl) {
      const transport = new StreamableHTTPClientTransport(
        new URL(connector.mcpUrl),
        authedFetch ? { fetch: authedFetch } : undefined,
      );
      await withTimeout(client.connect(transport), 7000, 'MCP connect');
    } else if (connector.transport === 'sse' && connector.mcpUrl) {
      const transport = new SSEClientTransport(new URL(connector.mcpUrl));
      await withTimeout(client.connect(transport), 7000, 'MCP SSE connect');
    } else if (connector.transport === 'stdio' && connector.mcpCommand) {
      const transport = new StdioClientTransport({
        command: connector.mcpCommand,
        args: connector.mcpArgs || [],
      });
      await withTimeout(client.connect(transport), 7000, 'MCP stdio connect');
    }

    const listed = await withTimeout(client.listTools(), 5000, 'MCP listTools');
    const discoveredTools: McpToolInfo[] = (listed.tools || []).map((t) => ({
      name: t.name,
      description: t.description || 'MCP tool',
      inputSchema: t.inputSchema as Record<string, unknown> | undefined,
    }));

    activeSessions.set(connector.id, { connectorId: connector.id, client });
    connector.connected = true;
    connector.lastError = undefined;
    connector.lastSyncedAt = new Date().toISOString();
    if (discoveredTools.length > 0) {
      connector.tools = discoveredTools;
    }
    connector.connectionModeLabel = hasAnyAuth
      ? `Authorized Live Cloud MCP (${connector.tools.length} tools)`
      : `Live Cloud MCP (${connector.tools.length} tools)`;
    return connector;
  } catch (err) {
    try {
      await client.close();
    } catch {
      // ignore close
    }
    throw err;
  }
}

export type ConnectFlowResult =
  | { action: 'connected'; connector: McpAppConnector }
  | { action: 'open_oauth'; authUrl: string; connector: McpAppConnector }
  | {
      action: 'needs_google_client';
      redirectUri: string;
      connector: McpAppConnector;
    }
  | {
      action: 'needs_oauth_setup';
      redirectUri: string;
      authorizationEndpoint?: string;
      connector: McpAppConnector;
    };

export async function startMcpConnectionOrOAuth(
  connector: McpAppConnector,
  redirectUri: string,
): Promise<ConnectFlowResult> {
  if (connector.transport === 'builtin') {
    connector.connected = true;
    connector.lastError = undefined;
    connector.lastSyncedAt = new Date().toISOString();
    return { action: 'connected', connector };
  }

  const db = loadDb();
  const savedAuth = db.mcpOAuth?.[connector.id];

  // If user already completed OAuth for this connector, connect live with their Bearer token
  if (savedAuth?.accessToken) {
    const token = (await getValidOAuthToken(connector.id)) || savedAuth.accessToken;
    try {
      await connectLiveMcpWithToken(connector, token);
      return { action: 'connected', connector };
    } catch {
      // If Google Workspace REST API works with this token, keep connected in REST-backed mode
      if (connector.mcpUrl?.includes('googleapis.com')) {
        connector.connected = true;
        connector.lastError = undefined;
        connector.lastSyncedAt = new Date().toISOString();
        connector.connectionModeLabel = 'Authorized via Google OAuth (REST Ready)';
        return { action: 'connected', connector };
      }
      // Otherwise clear invalid token and re-authorize below
      delete db.mcpOAuth[connector.id];
      saveDb(db);
    }
  }

  // Google Cloud MCP endpoints -> real Google OAuth 2.0 Sign-In
  if (connector.mcpUrl?.includes('googleapis.com')) {
    if (!db.googleOAuthClientId) {
      return {
        action: 'needs_google_client',
        redirectUri,
        connector,
      };
    }

    const { codeVerifier, codeChallenge } = createPkcePair();
    const state = base64Url(crypto.randomBytes(18));
    const scope =
      GOOGLE_SCOPES[connector.id] ||
      'https://www.googleapis.com/auth/userinfo.email openid';

    pendingOAuth.set(state, {
      connectorId: connector.id,
      codeVerifier,
      redirectUri,
      tokenEndpoint: 'https://oauth2.googleapis.com/token',
      clientId: db.googleOAuthClientId,
      clientSecret: db.googleOAuthClientSecret,
      createdAt: Date.now(),
    });

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', db.googleOAuthClientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', scope);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);

    return {
      action: 'open_oauth',
      authUrl: authUrl.toString(),
      connector,
    };
  }

  // If user configured manual Bearer token / custom headers for this custom MCP
  const customSecret = db.mcpSecrets?.[connector.id];
  if (
    customSecret &&
    (customSecret.bearerToken ||
      (customSecret.customHeaders &&
        Object.keys(customSecret.customHeaders).length > 0))
  ) {
    await connectLiveMcpWithToken(connector, undefined, customSecret);
    return { action: 'connected', connector };
  }

  // Standard MCP OAuth 2.0 (Dynamic Client Registration OR user-supplied Client ID like GitHub/Slack)
  if (connector.mcpUrl && connector.authType !== 'none') {
    const oauthMeta = await discoverProtectedResourceOAuth(connector.mcpUrl);
    if (oauthMeta) {
      let clientId = customSecret?.oauthClientId;
      let clientSecret = customSecret?.oauthClientSecret;

      if (!clientId && oauthMeta.registrationEndpoint) {
        const regRes = await fetch(oauthMeta.registrationEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Jerry Agentic Studio',
            redirect_uris: [redirectUri],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          }),
        });
        if (!regRes.ok) {
          const text = await regRes.text();
          throw new Error(`OAuth client registration failed (${regRes.status}): ${text}`);
        }
        const regJson = (await regRes.json()) as {
          client_id: string;
          client_secret?: string;
        };
        clientId = regJson.client_id;
        clientSecret = regJson.client_secret;
      }

      // Server requires OAuth (e.g. GitHub / Slack) and doesn't support anonymous DCR:
      // ask user once for Client ID or a Personal Access / Bearer Token instead of crashing!
      if (!clientId) {
        return {
          action: 'needs_oauth_setup',
          redirectUri,
          authorizationEndpoint: oauthMeta.authorizationEndpoint,
          connector,
        };
      }

      const { codeVerifier, codeChallenge } = createPkcePair();
      const state = base64Url(crypto.randomBytes(18));

      pendingOAuth.set(state, {
        connectorId: connector.id,
        codeVerifier,
        redirectUri,
        tokenEndpoint: oauthMeta.tokenEndpoint,
        clientId,
        clientSecret,
        resource: oauthMeta.resource,
        createdAt: Date.now(),
      });

      const authUrl = new URL(oauthMeta.authorizationEndpoint);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);
      if (oauthMeta.resource) {
        authUrl.searchParams.set('resource', oauthMeta.resource);
      }
      if (oauthMeta.scopesSupported?.length) {
        authUrl.searchParams.set('scope', oauthMeta.scopesSupported.join(' '));
      }

      return {
        action: 'open_oauth',
        authUrl: authUrl.toString(),
        connector,
      };
    }

    // Open MCP server without OAuth (when authType is 'none' or server has no OAuth discovery)
    await connectLiveMcpWithToken(connector);
    return { action: 'connected', connector };
  }

  if (connector.transport === 'stdio' && connector.mcpCommand) {
    await connectLiveMcpWithToken(connector);
    return { action: 'connected', connector };
  }

  throw new Error('Connector has no MCP endpoint configured.');
}

export async function completeOAuthCallback(params: {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}): Promise<{ ok: boolean; connectorName: string; message: string; connectorId?: string }> {
  if (params.error) {
    return {
      ok: false,
      connectorName: 'App',
      message: params.errorDescription || params.error,
    };
  }
  if (!params.code || !params.state) {
    return {
      ok: false,
      connectorName: 'App',
      message: 'Missing authorization code or state parameter.',
    };
  }

  const session = pendingOAuth.get(params.state);
  if (!session) {
    return {
      ok: false,
      connectorName: 'App',
      message: 'OAuth session expired or unknown. Please click Connect again.',
    };
  }
  pendingOAuth.delete(params.state);

  const db = loadDb();
  const connector = db.connectors.find((c) => c.id === session.connectorId);
  if (!connector) {
    return { ok: false, connectorName: 'App', message: 'Connector not found.' };
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', params.code);
  form.set('redirect_uri', session.redirectUri);
  form.set('client_id', session.clientId);
  form.set('code_verifier', session.codeVerifier);
  if (session.clientSecret) {
    form.set('client_secret', session.clientSecret);
  }
  if (session.resource) {
    form.set('resource', session.resource);
  }

  const tokRes = await fetch(session.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const tokJson = (await tokRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!tokRes.ok || !tokJson.access_token) {
    return {
      ok: false,
      connectorId: connector.id,
      connectorName: connector.name,
      message:
        tokJson.error_description ||
        tokJson.error ||
        `Token exchange failed (${tokRes.status})`,
    };
  }

  db.mcpOAuth[connector.id] = {
    accessToken: tokJson.access_token,
    refreshToken: tokJson.refresh_token,
    expiresAt: tokJson.expires_in
      ? Date.now() + tokJson.expires_in * 1000
      : undefined,
    tokenEndpoint: session.tokenEndpoint,
    clientId: session.clientId,
    clientSecret: session.clientSecret,
  };

  try {
    await connectLiveMcpWithToken(connector, tokJson.access_token);
  } catch {
    connector.connected = true;
    connector.lastError = undefined;
    connector.lastSyncedAt = new Date().toISOString();
    connector.connectionModeLabel = 'Authorized via OAuth';
  }

  saveDb(db);
  return {
    ok: true,
    connectorId: connector.id,
    connectorName: connector.name,
    message: `${connector.name} connected!`,
  };
}

export async function disconnectMcpConnector(
  connector: McpAppConnector,
): Promise<McpAppConnector> {
  const existing = activeSessions.get(connector.id);
  if (existing) {
    try {
      await existing.client.close();
    } catch {
      // ignore close errors
    }
    activeSessions.delete(connector.id);
  }
  const db = loadDb();
  if (db.mcpOAuth?.[connector.id]) {
    delete db.mcpOAuth[connector.id];
  }
  connector.connected = false;
  connector.lastError = undefined;
  return connector;
}

export async function callExternalMcpTool(
  connectorId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<string> {
  const db = loadDb();
  const connector = db.connectors.find((c) => c.id === connectorId);
  if (!connector || !connector.connected) {
    throw new Error(`MCP connector ${connectorId} is not connected.`);
  }

  let session = activeSessions.get(connectorId);
  if (
    !session &&
    (connector.transport === 'streamable-http' ||
      connector.transport === 'sse' ||
      connector.transport === 'stdio')
  ) {
    const token = await getValidOAuthToken(connectorId);
    const customSecret = db.mcpSecrets?.[connectorId];
    try {
      await connectLiveMcpWithToken(connector, token, customSecret);
      saveDb(db);
      session = activeSessions.get(connectorId);
    } catch (err) {
      throw new Error(formatMcpError(err));
    }
  }

  if (!session) {
    throw new Error(`No active MCP session for ${connector.name}.`);
  }

  try {
    const result = await session.client.callTool({
      name: toolName,
      arguments: args,
    });
    return JSON.stringify(result.content ?? result);
  } catch (err) {
    throw new Error(formatMcpError(err));
  }
}

function encodeRawMimeEmail(params: {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
}): string {
  const headers = [
    `To: ${params.to.join(', ')}`,
    ...(params.cc?.length ? [`Cc: ${params.cc.join(', ')}`] : []),
    ...(params.bcc?.length ? [`Bcc: ${params.bcc.join(', ')}`] : []),
    `Subject: ${params.subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    params.body,
  ];
  return base64Url(Buffer.from(headers.join('\r\n'), 'utf-8'));
}

export async function sendGmailEmail(params: {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  draftOnly?: boolean;
}): Promise<string> {
  const db = loadDb();
  const gmail = db.connectors.find((c) => c.id === 'mcp-gmail');
  const token = await getValidOAuthToken('mcp-gmail');

  if (!gmail?.connected || !token) {
    throw new Error(
      'Gmail is not connected yet. Open Connectors and click Connect on Gmail first.',
    );
  }

  // 1. Try Google Gmail Cloud MCP endpoint first if enabled in Google Cloud project
  const mcpTool = params.draftOnly ? 'create_draft' : 'send_message';
  try {
    const mcpRes = await fetch('https://gmailmcp.googleapis.com/mcp/v1', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: mcpTool,
          arguments: {
            to: params.to,
            ...(params.cc?.length ? { cc: params.cc } : {}),
            ...(params.bcc?.length ? { bcc: params.bcc } : {}),
            subject: params.subject,
            body: params.body,
          },
        },
      }),
    });
    const mcpJson = (await mcpRes.json()) as any;
    if (mcpRes.ok && !mcpJson?.result?.isError && !mcpJson?.error) {
      return `Gmail MCP ${params.draftOnly ? 'draft created' : 'email sent'} to ${params.to.join(', ')}.`;
    }
  } catch {
    // Fall through cleanly to Gmail REST API
  }

  // 2. Fallback to official Gmail REST API using the exact same authorized OAuth token
  const raw = encodeRawMimeEmail(params);
  const endpoint = params.draftOnly
    ? 'https://gmail.googleapis.com/gmail/v1/users/me/drafts'
    : 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
  const payload = params.draftOnly ? { message: { raw } } : { raw };

  const restRes = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const restJson = (await restRes.json()) as any;
  if (!restRes.ok) {
    throw new Error(
      restJson?.error?.message || `Gmail API error (HTTP ${restRes.status})`,
    );
  }

  return params.draftOnly
    ? `Saved Gmail draft (ID: ${restJson.id}) for ${params.to.join(', ')}.`
    : `Sent email via Gmail (ID: ${restJson.id}) to ${params.to.join(', ')}.`;
}

export async function listRecentGmailSummary(): Promise<string> {
  const token = await getValidOAuthToken('mcp-gmail');
  if (!token) {
    throw new Error('Gmail is not connected yet. Connect Gmail in Connectors.');
  }
  const listRes = await fetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5',
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const listJson = (await listRes.json()) as {
    messages?: Array<{ id: string }>;
    error?: { message?: string };
  };
  if (!listRes.ok) {
    throw new Error(
      listJson?.error?.message || `Gmail list error (HTTP ${listRes.status})`,
    );
  }
  const items: string[] = [];
  for (const m of (listJson.messages || []).slice(0, 5)) {
    const msgRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!msgRes.ok) continue;
    const msgJson = (await msgRes.json()) as {
      snippet?: string;
      payload?: { headers?: Array<{ name: string; value: string }> };
    };
    const headers = msgJson.payload?.headers || [];
    const from = headers.find((h) => h.name === 'From')?.value || 'Unknown';
    const subject = headers.find((h) => h.name === 'Subject')?.value || '(no subject)';
    items.push(`- ${subject} (from ${from}): ${(msgJson.snippet || '').slice(0, 90)}`);
  }
  return items.length > 0 ? items.join('\n') : 'Inbox has no recent messages.';
}

export async function createGoogleCalendarEvent(params: {
  summary: string;
  startIso: string;
  endIso?: string;
  description?: string;
}): Promise<string> {
  const db = loadDb();
  const cal = db.connectors.find((c) => c.id === 'mcp-calendar');
  const token = await getValidOAuthToken('mcp-calendar');

  if (!cal?.connected || !token) {
    throw new Error(
      'Google Calendar is not connected yet. Open Connectors and click Connect on Google Calendar first.',
    );
  }

  const startDate = new Date(params.startIso);
  const endDate = params.endIso
    ? new Date(params.endIso)
    : new Date(startDate.getTime() + 30 * 60 * 1000);

  // 1. Try Google Calendar MCP endpoint first
  try {
    const mcpRes = await fetch('https://calendarmcp.googleapis.com/mcp/v1', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: 'create_event',
          arguments: {
            summary: params.summary,
            start: { dateTime: startDate.toISOString() },
            end: { dateTime: endDate.toISOString() },
            ...(params.description ? { description: params.description } : {}),
          },
        },
      }),
    });
    const mcpJson = (await mcpRes.json()) as any;
    if (mcpRes.ok && !mcpJson?.result?.isError && !mcpJson?.error) {
      return `Calendar event "${params.summary}" created via Google Calendar MCP.`;
    }
  } catch {
    // Fall through to Calendar REST API
  }

  // 2. Fallback to Google Calendar REST API
  const restRes = await fetch(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        summary: params.summary,
        description: params.description,
        start: { dateTime: startDate.toISOString() },
        end: { dateTime: endDate.toISOString() },
      }),
    },
  );
  const restJson = (await restRes.json()) as any;
  if (!restRes.ok) {
    throw new Error(
      restJson?.error?.message || `Calendar API error (HTTP ${restRes.status})`,
    );
  }
  return `Created Google Calendar event "${params.summary}" (${restJson.htmlLink || restJson.id}).`;
}

export async function fetchCompactWebpage(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Jerry-Agentic-Studio/0.1 (Token-Saver Fetch)' },
  });
  if (!res.ok) {
    throw new Error(`Fetch failed with HTTP ${res.status}`);
  }
  const html = await res.text();
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3000);
}

export async function runBuiltinWebSearch(query: string): Promise<string> {
  const cleanQuery = query.trim();
  const lines: string[] = [];

  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      cleanQuery,
    )}&format=json&no_html=1&skip_disambig=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Jerry-AI-Agent/0.1' },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
      };
      if (data.AbstractText) {
        lines.push(`${data.Heading || cleanQuery}: ${data.AbstractText} (${data.AbstractURL || ''})`);
      }
      for (const topic of (data.RelatedTopics || []).slice(0, 4)) {
        if (topic.Text) {
          lines.push(`- ${topic.Text} ${topic.FirstURL ? `(${topic.FirstURL})` : ''}`);
        }
      }
    }
  } catch {
    // Fall through to Wikipedia / secondary search
  }

  // Fallback for newer entities / topics where DDG Instant Answer returns no abstract
  if (lines.length === 0) {
    try {
      const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        cleanQuery,
      )}&format=json&srlimit=4`;
      const wikiRes = await fetch(wikiUrl, {
        headers: { 'User-Agent': 'Jerry-AI-Agent/0.1' },
      });
      if (wikiRes.ok) {
        const wikiData = (await wikiRes.json()) as {
          query?: { search?: Array<{ title: string; snippet: string }> };
        };
        const hits = wikiData?.query?.search || [];
        if (hits.length > 0) {
          const topTitle = hits[0].title;
          try {
            const sumRes = await fetch(
              `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
                topTitle.replace(/\s+/g, '_'),
              )}`,
              { headers: { 'User-Agent': 'Jerry-AI-Agent/0.1' } },
            );
            if (sumRes.ok) {
              const sum = (await sumRes.json()) as {
                extract?: string;
                content_urls?: { desktop?: { page?: string } };
              };
              if (sum.extract) {
                lines.push(
                  `${topTitle}: ${sum.extract} (${sum.content_urls?.desktop?.page || ''})`,
                );
              }
            }
          } catch {
            // Keep snippet fallback below
          }
          for (const hit of hits.slice(0, 3)) {
            const cleanSnip = hit.snippet.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
            lines.push(`- ${hit.title}: ${cleanSnip}`);
          }
        }
      }
    } catch {
      // Ignore fallback error
    }
  }

  if (lines.length === 0) {
    return `Compact web search completed for "${cleanQuery}". No results returned from fallback sources.`;
  }
  return lines.join('\n').slice(0, 2200);
}
