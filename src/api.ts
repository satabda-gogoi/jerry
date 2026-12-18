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
    modelId: string;
    apiKey?: string;
    isOpenSource?: boolean;
  }) =>
    request<JerryBootstrapState>('/api/providers/custom', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  detectOllama: (baseUrl?: string) =>
    request<{ ok: boolean; count?: number; error?: string; state: JerryBootstrapState }>(
      '/api/providers/ollama/detect',
      {
        method: 'POST',
        body: JSON.stringify({ baseUrl }),
      },
    ),

  createTask: (payload: Partial<ScheduledTask>) =>
    request<{ task: ScheduledTask; state: JerryBootstrapState }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runTaskNow: (id: string) =>
    request<{ task: ScheduledTask; state: JerryBootstrapState }>(
      `/api/tasks/${id}/run`,
      { method: 'POST' },
    ),

  toggleTask: (id: string) =>
    request<{ task: ScheduledTask; state: JerryBootstrapState }>(
      `/api/tasks/${id}/toggle`,
      { method: 'POST' },
    ),

  deleteTask: (id: string) =>
    request<JerryBootstrapState>(`/api/tasks/${id}`, { method: 'DELETE' }),

  createAgent: (payload: {
    mode: 'command' | 'code';
    name?: string;
    emoji?: string;
    tagline?: string;
    codeHandler?: string;
    commandPrompt?: string;
  }) =>
    request<{ state: JerryBootstrapState }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteAgent: (id: string) =>
    request<JerryBootstrapState>(`/api/agents/${id}`, { method: 'DELETE' }),

  quickArtifact: (payload: {
    kind: 'docx' | 'xlsx';
    title: string;
    content: string;
  }) =>
    request<{ state: JerryBootstrapState }>('/api/artifacts/quick', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTokenSettings: (payload: Partial<TokenSaverSettings>) =>
    request<JerryBootstrapState>('/api/token-settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveMemory: (payload: { key: string; value: string; category: MemoryCategory }) =>
    request<{ state: JerryBootstrapState }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) =>
    request<JerryBootstrapState>(`/api/memories/${id}`, { method: 'DELETE' }),

  searchMemory: (query: string) =>
    request<{
      matches: Array<{
        kind: 'memory' | 'message' | 'task' | 'artifact';
        title: string;
        snippet: string;
        timestamp: string;
      }>;
    }>('/api/memories/search', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  clearRollingSummary: () =>
    request<JerryBootstrapState>('/api/memories/clear-summary', {
      method: 'POST',
    }),

  deleteArtifact: (id: string) =>
    request<JerryBootstrapState>(`/api/artifacts/${id}`, { method: 'DELETE' }),

  createProfile: (payload: { name: string; password?: string }) =>
    request<JerryBootstrapState>('/api/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  switchProfile: (id: string, password?: string) =>
    request<JerryBootstrapState>(`/api/profiles/${id}/switch`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  unlockProfile: (password: string) =>
    request<JerryBootstrapState>('/api/profiles/unlock', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  lockProfile: () =>
    request<JerryBootstrapState>('/api/profiles/lock', { method: 'POST' }),

  updateProfile: (payload: {
    name?: string;
    password?: string;
    removePassword?: boolean;
  }) =>
    request<JerryBootstrapState>('/api/profiles/update', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteProfile: (id: string) =>
    request<JerryBootstrapState>(`/api/profiles/${id}`, { method: 'DELETE' }),
};
