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
  targetAppId?: string;
  recipientOrChannel?: string;
  enabled: boolean;
  status: 'scheduled' | 'running' | 'completed' | 'paused' | 'error';
  lastRunAt?: string;
  lastResult?: string;
  lastArtifactId?: string;
  runCount: number;
  createdAt: string;
}

export interface CustomAgent {
  id: string;
  name: string;
  tagline: string;
  emoji: string;
  kind: 'builtin' | 'command' | 'code';
  preferredTier: 'auto' | 'lite' | 'balanced' | 'pro' | 'local';
  systemPrompt: string;
  codeHandler?: string;
  allowedTools: string[];
  createdAt: string;
  runsCount: number;
}

export interface GeneratedArtifact {
  id: string;
  title: string;
  kind: 'docx' | 'xlsx' | 'md';
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  previewSummary: string;
}

export interface TokenSavingsBreakdown {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokensSaved: number;
  savedByCache: number;
  savedByToolPruning: number;
  savedByModelRouting: number;
  savedByCompaction: number;
  cacheHits: number;
  deterministicRuns: number;
  estimatedUsdSaved: number;
}

export type MemoryCategory = 'contact' | 'preference' | 'project' | 'fact';

export interface MemoryItem {
  id: string;
  key: string;
  value: string;
  category: MemoryCategory;
  source: 'user' | 'auto' | 'ai';
  createdAt: string;
  lastUsedAt?: string;
}

export interface TokenSaverSettings {
  enabled: boolean;
  semanticCache: boolean;
  lazyToolPruning: boolean;
  smartTierRouting: boolean;
  historyCompaction: boolean;
  deterministicSkillsFirst: boolean;
  memoryRecall: boolean;
  maxHistoryTurns: number;
}

export interface ChatTurnMetric {
  promptTokens: number;
  completionTokens: number;
  tokensSaved: number;
  savingsReasons: string[];
  providerName: string;
  modelUsed: string;
  cacheHit: boolean;
  toolsInjected: number;
  toolsSkipped: number;
  latencyMs: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  agentId?: string;
  artifacts?: GeneratedArtifact[];
  scheduledTask?: ScheduledTask;
  toolCalls?: Array<{ tool: string; summary: string }>;
  metrics?: ChatTurnMetric;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  rollingSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

export interface LocalProfileSummary {
  id: string;
  name: string;
  avatarColor: string;
  hasPassword: boolean;
  createdAt: string;
}

export interface JerryBootstrapState {
  locked: boolean;
  profiles: LocalProfileSummary[];
  activeProfile: LocalProfileSummary;
  providers: LlmProviderConfig[];
  connectors: McpAppConnector[];
  tasks: ScheduledTask[];
  agents: CustomAgent[];
  artifacts: GeneratedArtifact[];
  tokenStats: TokenSavingsBreakdown;
  tokenSettings: TokenSaverSettings;
  memories: MemoryItem[];
  rollingSummary: string;
  chats: ChatSessionSummary[];
  activeChatId: string;
  messages: ChatMessage[];
  googleOAuthConfigured: boolean;
  oauthCallbackUrl: string;
}
