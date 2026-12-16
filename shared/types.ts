export type LlmKind =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'groq'
  | 'openrouter'
  | 'ollama'
  | 'lmstudio'
  | 'custom';

export interface LlmModelOption {
  id: string;
  label: string;
  tier: 'lite' | 'balanced' | 'pro' | 'local';
  costPer1MTokensUsd: number;
  supportsTools: boolean;
}

export interface LlmProviderConfig {
  id: string;
  name: string;
  kind: LlmKind;
  isOpenSource: boolean;
  isLocal: boolean;
  baseUrl?: string;
  apiKeyMasked?: string;
  hasApiKey: boolean;
  enabled: boolean;
  isDefault?: boolean;
  models: LlmModelOption[];
  selectedModel: string;
  notes?: string;
}

export type McpTransportKind =
  | 'builtin'
  | 'streamable-http'
  | 'sse'
  | 'stdio'
  | 'oauth-ready';

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpAppConnector {
  id: string;
  name: string;
  category:
    | 'email'
    | 'docs'
    | 'sheets'
    | 'drive'
    | 'calendar'
    | 'notion'
    | 'web'
    | 'custom';
  description: string;
  icon: string;
  accentColor: string;
  transport: McpTransportKind;
  mcpUrl?: string;
  mcpCommand?: string;
  mcpArgs?: string[];
  packageName?: string;
  requiresApiKey: boolean;
  connected: boolean;
  connectionModeLabel: string;
  lastSyncedAt?: string;
  lastError?: string;
  tools: McpToolInfo[];
  isCustom?: boolean;
  authType?: 'oauth' | 'bearer' | 'headers' | 'none';
  hasAuthCredentials?: boolean;
}

export type TaskCategory =
  | 'email'
  | 'document'
  | 'spreadsheet'
  | 'calendar'
  | 'notion'
  | 'workflow';

export interface ScheduledTask {
  id: string;
  title: string;
  category: TaskCategory;
  scheduleType: 'once' | 'cron' | 'interval';
  cronExpression?: string;
  intervalMinutes?: number;
  runAt?: string;
  promptOrPayload: string;
