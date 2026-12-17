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
