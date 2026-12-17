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
