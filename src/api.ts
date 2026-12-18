import type {
  JerryBootstrapState,
  McpAppConnector,
  MemoryCategory,
  ScheduledTask,
  TokenSaverSettings,
} from '../shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  bootstrap: () => request<JerryBootstrapState>('/api/bootstrap'),

  sendChat: (payload: {
    prompt: string;
    chatId?: string;
    agentId?: string;
    providerId?: string;
    modelId?: string;
    skipCache?: boolean;
  }) =>
    request<{ state: JerryBootstrapState }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearChat: () =>
    request<JerryBootstrapState>('/api/chat/clear', { method: 'POST' }),

  createChat: (title?: string) =>
    request<{ state: JerryBootstrapState }>('/api/chats', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),

  selectChat: (id: string) =>
    request<JerryBootstrapState>(`/api/chats/${id}/select`, { method: 'POST' }),

  deleteChat: (id: string) =>
    request<JerryBootstrapState>(`/api/chats/${id}`, { method: 'DELETE' }),

  toggleConnector: (id: string) =>
    request<{
      action:
        | 'connected'
        | 'disconnected'
        | 'open_oauth'
        | 'needs_google_client'
        | 'needs_oauth_setup';
      authUrl?: string;
      redirectUri?: string;
      authorizationEndpoint?: string;
      connector: McpAppConnector;
      state: JerryBootstrapState;
    }>(`/api/connectors/${id}/toggle`, { method: 'POST' }),

  saveConnectorAuth: (
    id: string,
    payload: {
      bearerToken?: string;
      oauthClientId?: string;
      oauthClientSecret?: string;
    },
  ) =>
    request<{
      action:
        | 'connected'
        | 'disconnected'
        | 'open_oauth'
        | 'needs_google_client'
        | 'needs_oauth_setup';
      authUrl?: string;
      redirectUri?: string;
      authorizationEndpoint?: string;
      connector: McpAppConnector;
      state: JerryBootstrapState;
    }>(`/api/connectors/${id}/auth`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addCustomConnector: (payload: {
    name?: string;
    linkOrCommand: string;
    authType?: 'oauth' | 'bearer' | 'headers' | 'none';
    bearerToken?: string;
    customHeaders?: Record<string, string>;
    oauthClientId?: string;
    oauthClientSecret?: string;
  }) =>
    request<{
      action:
        | 'connected'
        | 'disconnected'
        | 'open_oauth'
        | 'needs_google_client'
        | 'needs_oauth_setup';
      authUrl?: string;
      redirectUri?: string;
      authorizationEndpoint?: string;
      connector: McpAppConnector;
      state: JerryBootstrapState;
    }>('/api/connectors/custom', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteConnector: (id: string) =>
    request<JerryBootstrapState>(`/api/connectors/${id}`, { method: 'DELETE' }),

  saveGoogleOAuthClient: (payload: { clientId: string; clientSecret?: string }) =>
    request<JerryBootstrapState>('/api/oauth/google-config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProvider: (
    id: string,
    payload: {
      apiKey?: string;
      clearKey?: boolean;
      baseUrl?: string;
      selectedModel?: string;
      enabled?: boolean;
      setDefault?: boolean;
    },
  ) =>
    request<JerryBootstrapState>(`/api/providers/${id}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addCustomProvider: (payload: {
    name: string;
    baseUrl: string;
