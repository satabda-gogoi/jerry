import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  decryptSecretPayload,
  encryptSecretPayload,
} from './secretVault.js';
import type {
  ChatMessage,
  ChatSession,
  CustomAgent,
  GeneratedArtifact,
  JerryBootstrapState,
  LlmProviderConfig,
  LocalProfileSummary,
  McpAppConnector,
  MemoryItem,
  ScheduledTask,
  TokenSaverSettings,
  TokenSavingsBreakdown,
} from '../shared/types.js';

export interface LocalProfileRecord {
  id: string;
  name: string;
  avatarColor: string;
  passwordHash?: string;
  salt?: string;
  createdAt: string;
}

interface ProfilesIndex {
  activeProfileId: string;
  profiles: LocalProfileRecord[];
}

export interface StoredProviderSecret {
  providerId: string;
  apiKey: string;
}

export interface McpOAuthState {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecret?: string;
}

export interface McpCustomSecret {
  bearerToken?: string;
  customHeaders?: Record<string, string>;
  oauthClientId?: string;
  oauthClientSecret?: string;
}

export interface JerryDatabase {
  providers: LlmProviderConfig[];
  secrets: Record<string, string>;
  mcpOAuth: Record<string, McpOAuthState>;
  mcpSecrets?: Record<string, McpCustomSecret>;
  googleOAuthClientId?: string;
  googleOAuthClientSecret?: string;
  connectors: McpAppConnector[];
  tasks: ScheduledTask[];
  agents: CustomAgent[];
  artifacts: GeneratedArtifact[];
  memories: MemoryItem[];
  rollingSummary: string;
  chats: ChatSession[];
  activeChatId: string;
  tokenStats: TokenSavingsBreakdown;
  tokenSettings: TokenSaverSettings;
  messages: ChatMessage[];
  promptCache: Record<
    string,
    {
      reply: string;
      createdAt: string;
      savedTokensEstimate: number;
    }
  >;
}

export function getDataDir(): string {
  return process.env.JERRY_DATA_DIR
    ? path.resolve(process.env.JERRY_DATA_DIR)
    : path.resolve(process.cwd(), 'data');
}

export function getOutputsDir(): string {
  return path.join(getDataDir(), 'outputs');
}

function getProfilesDir(): string {
  return path.join(getDataDir(), 'profiles');
}

function getProfilesIndexPath(): string {
  return path.join(getDataDir(), 'jerry-profiles.json');
}

function getLegacyDbPath(): string {
  return path.join(getDataDir(), 'jerry-db.json');
}

function getProfileDbPath(profileId: string): string {
  return path.join(getProfilesDir(), `${profileId}.json`);
}

export const DATA_DIR = getDataDir();
export const OUTPUTS_DIR = getOutputsDir();

export function maskSecret(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function createWelcomeMessage(): ChatMessage {
  return {
    id: 'msg-welcome',
    role: 'assistant',
    content:
      "Hi! I'm **Jerry**, your open-source AI agent. Ask me to schedule emails or calendar events, build Google Docs (`.docx`) & Google Sheets (`.xlsx`), search the web, or sync with Notion and Google Drive.",
    createdAt: new Date().toISOString(),
  };
}

export function createChatSession(title = 'New Chat'): ChatSession {
  const now = new Date().toISOString();
  return {
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    messages: [createWelcomeMessage()],
    rollingSummary: '',
    createdAt: now,
    updatedAt: now,
  };
}

export function getActiveChat(db: JerryDatabase, chatId?: string): ChatSession {
  if (!db.chats || db.chats.length === 0) {
    const first = createChatSession('Studio Session');
    if (db.messages && db.messages.length > 0) {
      first.messages = db.messages;
      first.rollingSummary = db.rollingSummary || '';
      const firstUser = db.messages.find((m) => m.role === 'user');
      if (firstUser) {
        first.title = firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 40);
      }
    }
    db.chats = [first];
    db.activeChatId = first.id;
  }
  const targetId = chatId || db.activeChatId;
  const found = db.chats.find((c) => c.id === targetId);
  if (found) {
    db.activeChatId = found.id;
    return found;
  }
  db.activeChatId = db.chats[0].id;
  return db.chats[0];
}

function createInitialDb(): JerryDatabase {
  const envGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const envOpenAiKey = (process.env.OPENAI_API_KEY || '').trim();
  const envAnthropicKey = (process.env.ANTHROPIC_API_KEY || '').trim();
  const ollamaUrl = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').trim();

  const secrets: Record<string, string> = {};
  if (envGeminiKey) secrets['gemini'] = envGeminiKey;
  if (envOpenAiKey) secrets['openai'] = envOpenAiKey;
  if (envAnthropicKey) secrets['anthropic'] = envAnthropicKey;

  const providers: LlmProviderConfig[] = [
    {
      id: 'gemini',
      name: 'Google Gemini',
      kind: 'gemini',
      isOpenSource: false,
      isLocal: false,
      hasApiKey: Boolean(envGeminiKey),
      apiKeyMasked: envGeminiKey ? maskSecret(envGeminiKey) : '',
      enabled: Boolean(envGeminiKey),
      isDefault: true,
      selectedModel: process.env.JERRY_DEFAULT_MODEL || 'gemini-3.5-flash',
      notes: 'Great free tier + ultra-low token cost Flash-Lite routing.',
      models: [
        {
          id: 'gemini-3.5-flash-lite',
          label: 'Gemini 3.5 Flash-Lite (Token Saver)',
          tier: 'lite',
          costPer1MTokensUsd: 0.1,
          supportsTools: true,
        },
        {
          id: 'gemini-3.5-flash',
          label: 'Gemini 3.5 Flash',
          tier: 'balanced',
          costPer1MTokensUsd: 0.3,
          supportsTools: true,
        },
        {
          id: 'gemini-pro-latest',
          label: 'Gemini Pro Latest',
          tier: 'pro',
          costPer1MTokensUsd: 1.25,
          supportsTools: true,
        },
        {
          id: 'gemma-4-26b-a4b-it',
          label: 'Gemma 4 26B (Open-Weights)',
          tier: 'lite',
          costPer1MTokensUsd: 0.08,
          supportsTools: true,
        },
      ],
    },
    {
      id: 'ollama',
      name: 'Ollama (Local Open-Source)',
      kind: 'ollama',
      isOpenSource: true,
      isLocal: true,
      baseUrl: ollamaUrl,
      hasApiKey: false,
      enabled: true,
      selectedModel: 'llama3.2:3b',
      notes: 'Zero API cost! Runs open-weights models locally via Ollama.',
      models: [
        {
          id: 'llama3.2:3b',
          label: 'Llama 3.2 3B (Fast Local)',
          tier: 'local',
          costPer1MTokensUsd: 0,
          supportsTools: true,
        },
        {
          id: 'qwen2.5:7b',
          label: 'Qwen 2.5 7B (Tool & Code)',
          tier: 'local',
          costPer1MTokensUsd: 0,
          supportsTools: true,
        },
        {
          id: 'mistral:7b',
          label: 'Mistral 7B',
          tier: 'local',
          costPer1MTokensUsd: 0,
          supportsTools: false,
        },
      ],
    },
    {
      id: 'lmstudio',
      name: 'LM Studio / vLLM (OpenAI-Compatible)',
      kind: 'lmstudio',
      isOpenSource: true,
      isLocal: true,
      baseUrl: 'http://localhost:1234/v1',
      hasApiKey: false,
      enabled: false,
      selectedModel: 'local-model',
      notes: 'Connect any open-source model hosted in LM Studio, vLLM, or llama.cpp.',
      models: [
        {
          id: 'local-model',
          label: 'Active Local Model',
          tier: 'local',
          costPer1MTokensUsd: 0,
          supportsTools: true,
        },
      ],
    },
    {
      id: 'openai',
      name: 'OpenAI',
      kind: 'openai',
      isOpenSource: false,
      isLocal: false,
      hasApiKey: Boolean(envOpenAiKey),
      apiKeyMasked: envOpenAiKey ? maskSecret(envOpenAiKey) : '',
      enabled: Boolean(envOpenAiKey),
      selectedModel: 'gpt-4o-mini',
      models: [
        {
          id: 'gpt-4o-mini',
          label: 'GPT-4o mini (Token Saver)',
          tier: 'lite',
          costPer1MTokensUsd: 0.15,
          supportsTools: true,
        },
        {
          id: 'gpt-4.1',
          label: 'GPT-4.1',
          tier: 'pro',
          costPer1MTokensUsd: 2.0,
          supportsTools: true,
        },
      ],
    },
    {
      id: 'groq',
      name: 'Groq (Fast Open-Weights)',
      kind: 'groq',
      isOpenSource: true,
      isLocal: false,
      baseUrl: 'https://api.groq.com/openai/v1',
      hasApiKey: false,
      enabled: false,
      selectedModel: 'llama-3.3-70b-versatile',
      models: [
        {
          id: 'llama-3.1-8b-instant',
          label: 'Llama 3.1 8B Instant',
          tier: 'lite',
          costPer1MTokensUsd: 0.05,
          supportsTools: true,
        },
        {
          id: 'llama-3.3-70b-versatile',
          label: 'Llama 3.3 70B',
          tier: 'balanced',
          costPer1MTokensUsd: 0.59,
          supportsTools: true,
        },
      ],
    },
    {
      id: 'anthropic',
      name: 'Anthropic Claude',
      kind: 'anthropic',
      isOpenSource: false,
      isLocal: false,
      hasApiKey: Boolean(envAnthropicKey),
      apiKeyMasked: envAnthropicKey ? maskSecret(envAnthropicKey) : '',
      enabled: Boolean(envAnthropicKey),
      selectedModel: 'claude-3-5-haiku-latest',
      models: [
        {
          id: 'claude-3-5-haiku-latest',
          label: 'Claude 3.5 Haiku',
          tier: 'lite',
          costPer1MTokensUsd: 0.8,
          supportsTools: true,
        },
        {
          id: 'claude-sonnet-4-20250514',
          label: 'Claude Sonnet 4',
          tier: 'pro',
          costPer1MTokensUsd: 3.0,
          supportsTools: true,
        },
      ],
    },
  ];

  const connectors: McpAppConnector[] = [
    {
      id: 'mcp-gmail',
      name: 'Gmail',
      category: 'email',
      description: 'Schedule emails, draft replies, and summarize threads via Google Gmail MCP.',
      icon: 'Mail',
      accentColor: '#F6C6B8',
      transport: 'streamable-http',
      mcpUrl: 'https://gmailmcp.googleapis.com/mcp/v1',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Google OAuth Required • Click Connect',
      tools: [
        {
          name: 'schedule_email',
          description: 'Schedule or draft an email via Gmail MCP.',
        },
        {
          name: 'summarize_inbox_digest',
          description: 'Create a compact bullet digest of queued emails.',
        },
      ],
    },
    {
      id: 'mcp-calendar',
      name: 'Google Calendar',
      category: 'calendar',
      description: 'Schedule meetings, reminders, and recurring digests via Google Calendar MCP.',
      icon: 'CalendarClock',
      accentColor: '#FBE3B5',
      transport: 'streamable-http',
      mcpUrl: 'https://calendarmcp.googleapis.com/mcp/v1',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Google OAuth Required • Click Connect',
      tools: [
        {
          name: 'create_calendar_event',
          description: 'Create or schedule a calendar event.',
        },
      ],
    },
    {
      id: 'mcp-drive',
      name: 'Google Drive',
      category: 'drive',
      description: 'Search, organize, and link workspace files via Google Drive MCP.',
      icon: 'HardDrive',
      accentColor: '#DCE8C8',
      transport: 'streamable-http',
      mcpUrl: 'https://drivemcp.googleapis.com/mcp/v1',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Google OAuth Required • Click Connect',
      tools: [
        {
          name: 'search_drive_files',
          description: 'Find files and folders in Google Drive.',
        },
      ],
    },
    {
      id: 'mcp-google-docs',
      name: 'Google Docs',
      category: 'docs',
      description: 'Create structured documents via Google Docs MCP + local .docx export.',
      icon: 'FileText',
      accentColor: '#CBE0F5',
      transport: 'streamable-http',
      mcpUrl: 'https://docsmcp.googleapis.com/mcp/v1',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Google OAuth Required • Click Connect',
      tools: [
        {
          name: 'create_word_doc',
          description: 'Create a formatted Google Doc / .docx document.',
        },
      ],
    },
    {
      id: 'mcp-google-sheets',
      name: 'Google Sheets',
      category: 'sheets',
      description: 'Build trackers and budgets via Google Sheets MCP + local .xlsx export.',
      icon: 'FileSpreadsheet',
      accentColor: '#CBE7D3',
      transport: 'streamable-http',
      mcpUrl: 'https://sheetsmcp.googleapis.com/mcp/v1',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Google OAuth Required • Click Connect',
      tools: [
        {
          name: 'create_excel_sheet',
          description: 'Create a multi-column Google Sheet / .xlsx workbook.',
        },
      ],
    },
    {
      id: 'mcp-notion',
      name: 'Notion',
      category: 'notion',
      description: 'Sync meeting notes, project pages, and databases with Notion Cloud MCP.',
      icon: 'NotebookPen',
      accentColor: '#E5DDD0',
      transport: 'streamable-http',
      mcpUrl: 'https://mcp.notion.com/mcp',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Notion OAuth • Click Connect to Sign In',
      tools: [
        {
          name: 'notion_append_page',
          description: 'Append structured notes to a Notion page.',
        },
        {
          name: 'notion_search',
          description: 'Search pages and databases in Notion.',
        },
      ],
    },
    {
      id: 'mcp-web-search',
      name: 'Web Search (Built-in)',
      category: 'web',
      description: 'Built-in compact web search & token-trimmed webpage reader with 0 API keys.',
      icon: 'Globe',
      accentColor: '#D6CCF7',
      transport: 'builtin',
      packageName: '@jerry/web-search-mcp',
      requiresApiKey: false,
      connected: true,
      connectionModeLabel: 'Built-in Zero-Key Search & Fetch',
      lastSyncedAt: new Date().toISOString(),
      tools: [
        {
          name: 'web_search',
          description: 'Search the web cleanly with compact, low-token summaries.',
        },
        {
          name: 'fetch_url_compact',
          description: 'Fetch a webpage and strip noisy HTML to save tokens.',
        },
      ],
    },
    {
      id: 'mcp-tavily',
      name: 'Tavily Research MCP',
      category: 'web',
      description: 'AI-focused web search & concise extraction via Tavily Cloud MCP.',
      icon: 'Compass',
      accentColor: '#D6E8F8',
      transport: 'streamable-http',
      mcpUrl: 'https://mcp.tavily.com/mcp',
      requiresApiKey: false,
      connected: false,
      connectionModeLabel: 'Tavily OAuth • Click Connect to Sign In',
      tools: [
        {
          name: 'tavily_search',
          description: 'Run AI-ready web search via Tavily MCP.',
        },
      ],
    },
  ];

  const agents: CustomAgent[] = [
    {
      id: 'agent-scheduler',
      name: 'Cadence',
      tagline: 'Gmail & Google Calendar Concierge',
      emoji: 'calendar',
      kind: 'builtin',
      preferredTier: 'lite',
      systemPrompt:
        'You are Cadence, Jerry’s scheduling specialist for Gmail and Google Calendar. Convert requests into concise scheduled emails or calendar events using minimal tokens.',
      allowedTools: ['schedule_email', 'create_calendar_event'],
      createdAt: new Date().toISOString(),
      runsCount: 0,
    },
    {
      id: 'agent-studio',
      name: 'Mochi',
      tagline: 'Google Docs, Sheets & Notion Maker',
      emoji: 'file-text',
      kind: 'builtin',
      preferredTier: 'balanced',
      systemPrompt:
        'You are Mochi, Jerry’s workspace maker. Produce clean, well-structured Google Docs (.docx), Google Sheets (.xlsx), and Notion notes.',
      allowedTools: ['create_word_doc', 'create_excel_sheet', 'notion_append_page'],
      createdAt: new Date().toISOString(),
      runsCount: 0,
    },
    {
      id: 'agent-saver',
      name: 'Pip',
      tagline: 'Ultra-Frugal Web Research & Digest Bot',
      emoji: 'leaf',
      kind: 'builtin',
      preferredTier: 'lite',
      systemPrompt:
        'You are Pip, optimized for maximum token savings. Use web_search and fetch_url_compact and answer in crisp bullets.',
      allowedTools: ['web_search', 'fetch_url_compact', 'summarize_inbox_digest'],
      createdAt: new Date().toISOString(),
      runsCount: 0,
    },
  ];

  const tasks: ScheduledTask[] = [
    {
      id: 'task-welcome-digest',
      title: 'Monday Morning Weekly Goals Sheet',
      category: 'spreadsheet',
      scheduleType: 'cron',
      cronExpression: '0 9 * * 1',
      promptOrPayload:
        'Create a compact weekly priorities tracker for the team.',
      targetAppId: 'mcp-google-sheets',
      recipientOrChannel: 'Google Sheets',
      enabled: true,
      status: 'scheduled',
      runCount: 0,
      createdAt: new Date().toISOString(),
    },
  ];

  const tokenStats: TokenSavingsBreakdown = {
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalTokensSaved: 0,
    savedByCache: 0,
    savedByToolPruning: 0,
    savedByModelRouting: 0,
    savedByCompaction: 0,
    cacheHits: 0,
    deterministicRuns: 0,
    estimatedUsdSaved: 0,
  };

  const tokenSettings: TokenSaverSettings = {
    enabled: true,
    semanticCache: true,
    lazyToolPruning: true,
    smartTierRouting: true,
    historyCompaction: true,
    deterministicSkillsFirst: true,
    memoryRecall: true,
    maxHistoryTurns: 4,
  };

  const firstChat = createChatSession('Studio Session');

  const googleClientId =
    (process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.CLIENT_ID || '').trim() ||
    undefined;
  const googleClientSecret =
    (
      process.env.GOOGLE_OAUTH_CLIENT_SECRET ||
      process.env.CLIENT_SECRET ||
      ''
    ).trim() || undefined;

  return {
    providers,
    secrets,
    mcpOAuth: {},
    googleOAuthClientId: googleClientId,
    googleOAuthClientSecret: googleClientSecret,
    connectors,
    tasks,
    agents,
    artifacts: [],
    memories: [],
    rollingSummary: '',
    chats: [firstChat],
    activeChatId: firstChat.id,
    tokenStats,
    tokenSettings,
    messages: firstChat.messages,
    promptCache: {},
  };
}

const PROFILE_COLORS = ['#F6C6B8', '#CBE7D3', '#D6CCF7', '#FBE3B5', '#CBE0F5'];
const cachedProfileDbs = new Map<string, JerryDatabase>();
const unlockedProfileIds = new Set<string>();

let sqliteConn: DatabaseSync | null = null;
let sqliteConnDir = '';

function getSqliteDbPath(): string {
  return path.join(getDataDir(), 'jerry.db');
}

function getSqlite(): DatabaseSync {
  const dir = getDataDir();
  if (sqliteConn && sqliteConnDir === dir) {
    return sqliteConn;
  }
  if (sqliteConn) {
    try {
      sqliteConn.close();
    } catch {
      // ignore close error
    }
    sqliteConn = null;
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(getOutputsDir(), { recursive: true });

  const conn = new DatabaseSync(getSqliteDbPath());
  conn.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      password_hash TEXT,
      salt TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profile_state (
      profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      providers_json TEXT NOT NULL,
      connectors_json TEXT NOT NULL,
      tasks_json TEXT NOT NULL,
      agents_json TEXT NOT NULL,
      artifacts_json TEXT NOT NULL,
      token_stats_json TEXT NOT NULL,
      token_settings_json TEXT NOT NULL,
      prompt_cache_json TEXT NOT NULL,
      active_chat_id TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chats (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      title TEXT NOT NULL,
      rolling_summary TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      PRIMARY KEY (profile_id, id)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      profile_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      agent_id TEXT,
      tool_calls_json TEXT,
      artifacts_json TEXT,
      scheduled_task_json TEXT,
      metrics_json TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (profile_id, chat_id, id),
      FOREIGN KEY (profile_id, chat_id) REFERENCES chats(profile_id, id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS memories (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      category TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      PRIMARY KEY (profile_id, id)
    );

    CREATE TABLE IF NOT EXISTS encrypted_secrets (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      secret_key TEXT NOT NULL,
      mode TEXT NOT NULL,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (profile_id, secret_key)
    );
  `);

  sqliteConn = conn;
  sqliteConnDir = dir;
  migrateLegacyJsonToSqlite(conn);
  return conn;
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 32).toString('hex');
}

function toProfileSummary(p: LocalProfileRecord): LocalProfileSummary {
  return {
    id: p.id,
    name: p.name,
    avatarColor: p.avatarColor,
    hasPassword: Boolean(p.passwordHash),
    createdAt: p.createdAt,
  };
}

export function ensureDirs(): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.mkdirSync(getOutputsDir(), { recursive: true });
}

function normalizeLoadedDb(parsed: JerryDatabase): JerryDatabase {
  const fresh = createInitialDb();
  parsed.mcpOAuth = parsed.mcpOAuth || {};
  parsed.mcpSecrets = parsed.mcpSecrets || {};
  parsed.secrets = parsed.secrets || {};
  parsed.memories = parsed.memories || [];
  parsed.rollingSummary = parsed.rollingSummary || '';
  if (parsed.tokenSettings && parsed.tokenSettings.memoryRecall === undefined) {
    parsed.tokenSettings.memoryRecall = true;
  }
  if (!parsed.chats || parsed.chats.length === 0) {
    const migrated = createChatSession('Previous Studio Chat');
    if (parsed.messages && parsed.messages.length > 0) {
      migrated.messages = parsed.messages;
      migrated.rollingSummary = parsed.rollingSummary || '';
      const firstUser = parsed.messages.find((m) => m.role === 'user');
      if (firstUser) {
        migrated.title = firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 40);
      }
    }
    parsed.chats = [migrated];
    parsed.activeChatId = migrated.id;
  }
  if (fresh.googleOAuthClientId && !parsed.googleOAuthClientId) {
    parsed.googleOAuthClientId = fresh.googleOAuthClientId;
  }
  if (fresh.googleOAuthClientSecret && !parsed.googleOAuthClientSecret) {
    parsed.googleOAuthClientSecret = fresh.googleOAuthClientSecret;
  }
  const existingMap = new Map(
    (parsed.connectors || []).map((c) => [c.id, c]),
  );
  const existingCustom = (parsed.connectors || []).filter(
    (c) => c.isCustom && c.id !== 'mcp-serpapi',
  );
  parsed.connectors = [
    ...existingCustom,
    ...fresh.connectors.map((c) => {
      const prev = existingMap.get(c.id);
      const hasRealToken = Boolean(parsed.mcpOAuth?.[c.id]?.accessToken);
      if (c.transport === 'builtin') {
        return { ...c, connected: prev ? prev.connected : c.connected };
      }
      if (hasRealToken && prev?.connected) {
        return {
          ...c,
          connected: true,
          connectionModeLabel: prev.connectionModeLabel,
          tools: prev.tools?.length ? prev.tools : c.tools,
          lastSyncedAt: prev.lastSyncedAt,
        };
      }
      return c;
    }),
  ];
  parsed.tasks = (parsed.tasks || []).filter(
    (t) =>
      (t.category as string) !== 'social_post' &&
      (t.category as string) !== 'presentation',
  );
  if (parsed.artifacts) {
    parsed.artifacts = parsed.artifacts.filter(
      (a) => (a.kind as string) !== 'pptx',
    );
  }
  for (const ag of parsed.agents || []) {
    if (ag.id === 'agent-scheduler') ag.emoji = 'calendar';
    else if (ag.id === 'agent-studio') ag.emoji = 'file-text';
    else if (ag.id === 'agent-saver') ag.emoji = 'leaf';
  }
  const envGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (envGeminiKey && !parsed.secrets?.gemini) {
    parsed.secrets.gemini = envGeminiKey;
    const gem = parsed.providers.find((p) => p.id === 'gemini');
    if (gem) {
      gem.hasApiKey = true;
      gem.apiKeyMasked = maskSecret(envGeminiKey);
      gem.enabled = true;
    }
  }
  return parsed;
}

function writeSecretRecord(
  conn: DatabaseSync,
  profileId: string,
  secretKey: string,
  value: unknown,
): void {
  const dir = getDataDir();
  const { mode, payload } = encryptSecretPayload(JSON.stringify(value ?? null), dir);
  conn
    .prepare(
      `INSERT INTO encrypted_secrets (profile_id, secret_key, mode, payload, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, secret_key) DO UPDATE SET
         mode = excluded.mode,
         payload = excluded.payload,
         updated_at = excluded.updated_at`,
    )
    .run(profileId, secretKey, mode, payload, new Date().toISOString());
}

function readSecretRecord<T>(
  conn: DatabaseSync,
  profileId: string,
  secretKey: string,
  fallback: T,
): T {
  const row = conn
    .prepare('SELECT mode, payload FROM encrypted_secrets WHERE profile_id = ? AND secret_key = ?')
    .get(profileId, secretKey) as { mode?: string; payload?: string } | undefined;
  if (!row?.mode || !row?.payload) return fallback;
  const plain = decryptSecretPayload(row.mode, row.payload, getDataDir());
  if (!plain) return fallback;
  try {
    return JSON.parse(plain) as T;
  } catch {
    return fallback;
  }
}

function writeProfileDbToSqlite(
  conn: DatabaseSync,
  profileId: string,
  db: JerryDatabase,
): void {
  const now = new Date().toISOString();
  const activeChat = getActiveChat(db);

  conn.exec('BEGIN IMMEDIATE');
  try {
    conn
      .prepare(
        `INSERT INTO profile_state (
           profile_id, providers_json, connectors_json, tasks_json, agents_json,
           artifacts_json, token_stats_json, token_settings_json, prompt_cache_json,
           active_chat_id, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(profile_id) DO UPDATE SET
           providers_json = excluded.providers_json,
           connectors_json = excluded.connectors_json,
           tasks_json = excluded.tasks_json,
           agents_json = excluded.agents_json,
           artifacts_json = excluded.artifacts_json,
           token_stats_json = excluded.token_stats_json,
           token_settings_json = excluded.token_settings_json,
           prompt_cache_json = excluded.prompt_cache_json,
           active_chat_id = excluded.active_chat_id,
           updated_at = excluded.updated_at`,
      )
      .run(
        profileId,
        JSON.stringify(db.providers),
        JSON.stringify(db.connectors),
        JSON.stringify(db.tasks),
        JSON.stringify(db.agents),
        JSON.stringify(db.artifacts),
        JSON.stringify(db.tokenStats),
        JSON.stringify(db.tokenSettings),
        JSON.stringify(db.promptCache || {}),
        activeChat.id,
        now,
      );

    conn.prepare('DELETE FROM chat_messages WHERE profile_id = ?').run(profileId);
    conn.prepare('DELETE FROM chats WHERE profile_id = ?').run(profileId);

    const insertChat = conn.prepare(
      `INSERT INTO chats (profile_id, id, seq, title, rolling_summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertMsg = conn.prepare(
      `INSERT INTO chat_messages (
         profile_id, chat_id, id, seq, role, content, agent_id,
         tool_calls_json, artifacts_json, scheduled_task_json, metrics_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    db.chats.forEach((chat, chatSeq) => {
      insertChat.run(
        profileId,
        chat.id,
        chatSeq,
        chat.title,
        chat.rollingSummary || '',
        chat.createdAt,
        chat.updatedAt,
      );
      chat.messages.forEach((msg, msgSeq) => {
        insertMsg.run(
          profileId,
          chat.id,
          msg.id,
          msgSeq,
          msg.role,
          msg.content,
          msg.agentId ?? null,
          msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
          msg.artifacts ? JSON.stringify(msg.artifacts) : null,
          msg.scheduledTask ? JSON.stringify(msg.scheduledTask) : null,
          msg.metrics ? JSON.stringify(msg.metrics) : null,
          msg.createdAt,
        );
      });
    });

    conn.prepare('DELETE FROM memories WHERE profile_id = ?').run(profileId);
    const insertMem = conn.prepare(
      `INSERT INTO memories (profile_id, id, key, value, category, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of db.memories || []) {
      insertMem.run(
        profileId,
        m.id,
        m.key,
        m.value,
        m.category,
        m.source,
        m.createdAt,
        m.lastUsedAt ?? null,
      );
    }

    // Encrypt all sensitive credentials & tokens inside OS-protected vault
    writeSecretRecord(conn, profileId, 'llm_secrets', db.secrets || {});
    writeSecretRecord(conn, profileId, 'mcp_oauth', db.mcpOAuth || {});
    writeSecretRecord(conn, profileId, 'mcp_secrets', db.mcpSecrets || {});
    writeSecretRecord(conn, profileId, 'google_oauth', {
      clientId: db.googleOAuthClientId || null,
      clientSecret: db.googleOAuthClientSecret || null,
    });

    conn.exec('COMMIT');
  } catch (err) {
    conn.exec('ROLLBACK');
    throw err;
  }
}

function migrateLegacyJsonToSqlite(conn: DatabaseSync): void {
  const countRow = conn.prepare('SELECT COUNT(*) as cnt FROM profiles').get() as { cnt: number };
  if (countRow && countRow.cnt > 0) return;

  const idxPath = getProfilesIndexPath();
  const legacySinglePath = getLegacyDbPath();

  if (fs.existsSync(idxPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(idxPath, 'utf-8')) as ProfilesIndex;
      if (idx.profiles?.length > 0) {
        const insertProfile = conn.prepare(
          'INSERT OR IGNORE INTO profiles (id, name, avatar_color, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        );
        for (const p of idx.profiles) {
          insertProfile.run(
            p.id,
            p.name,
            p.avatarColor,
            p.passwordHash ?? null,
            p.salt ?? null,
            p.createdAt,
          );
          const pPath = getProfileDbPath(p.id);
          if (fs.existsSync(pPath)) {
            const parsed = normalizeLoadedDb(
              JSON.parse(fs.readFileSync(pPath, 'utf-8')) as JerryDatabase,
            );
            writeProfileDbToSqlite(conn, p.id, parsed);
          }
        }
        conn
          .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
          .run('active_profile_id', idx.activeProfileId || idx.profiles[0].id);
        return;
      }
    } catch {
      // fall through
    }
  }

  const defaultId = 'profile-default';
  const now = new Date().toISOString();
  conn
    .prepare(
      'INSERT OR IGNORE INTO profiles (id, name, avatar_color, password_hash, salt, created_at) VALUES (?, ?, ?, NULL, NULL, ?)',
    )
    .run(defaultId, 'Default Workspace', '#F6C6B8', now);
  conn
    .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
    .run('active_profile_id', defaultId);

  if (fs.existsSync(legacySinglePath)) {
    try {
      const parsed = normalizeLoadedDb(
        JSON.parse(fs.readFileSync(legacySinglePath, 'utf-8')) as JerryDatabase,
      );
      writeProfileDbToSqlite(conn, defaultId, parsed);
    } catch {
      // ignore corrupted legacy file
    }
  }
}

function loadProfilesIndex(): ProfilesIndex {
  const conn = getSqlite();
  const rows = conn
    .prepare(
      'SELECT id, name, avatar_color, password_hash, salt, created_at FROM profiles ORDER BY created_at ASC',
    )
    .all() as Array<{
    id: string;
    name: string;
    avatar_color: string;
    password_hash: string | null;
    salt: string | null;
    created_at: string;
  }>;

  const meta = conn
    .prepare('SELECT value FROM app_meta WHERE key = ?')
    .get('active_profile_id') as { value?: string } | undefined;

  const profiles: LocalProfileRecord[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    avatarColor: r.avatar_color,
    passwordHash: r.password_hash ?? undefined,
    salt: r.salt ?? undefined,
    createdAt: r.created_at,
  }));

  if (profiles.length === 0) {
    const defaultId = 'profile-default';
    const createdAt = new Date().toISOString();
    conn
      .prepare(
        'INSERT INTO profiles (id, name, avatar_color, password_hash, salt, created_at) VALUES (?, ?, ?, NULL, NULL, ?)',
      )
      .run(defaultId, 'Default Workspace', '#F6C6B8', createdAt);
    conn
      .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
      .run('active_profile_id', defaultId);
    return {
      activeProfileId: defaultId,
      profiles: [
        {
          id: defaultId,
          name: 'Default Workspace',
          avatarColor: '#F6C6B8',
          createdAt,
        },
      ],
    };
  }

  return {
    activeProfileId: meta?.value || profiles[0].id,
    profiles,
  };
}

export function getActiveProfileRecord(): LocalProfileRecord {
  const idx = loadProfilesIndex();
  return (
    idx.profiles.find((p) => p.id === idx.activeProfileId) || idx.profiles[0]
  );
}

export function isActiveProfileLocked(): boolean {
  const active = getActiveProfileRecord();
  if (!active.passwordHash) return false;
  return !unlockedProfileIds.has(active.id);
}

export function createProfile(params: {
  name: string;
  password?: string;
}): LocalProfileSummary {
  const conn = getSqlite();
  const idx = loadProfilesIndex();
  const id = `profile-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
  const color = PROFILE_COLORS[idx.profiles.length % PROFILE_COLORS.length];
  let salt: string | undefined;
  let passwordHash: string | undefined;
  if (params.password && params.password.trim()) {
    salt = crypto.randomBytes(16).toString('hex');
    passwordHash = hashPassword(params.password.trim(), salt);
  }

  const createdAt = new Date().toISOString();
  const record: LocalProfileRecord = {
    id,
    name: params.name.trim(),
    avatarColor: color,
    salt,
    passwordHash,
    createdAt,
  };

  const newDb = createInitialDb();
  const currentDb = loadDb();
  newDb.providers = JSON.parse(JSON.stringify(currentDb.providers));
  newDb.secrets = { ...currentDb.secrets };
  newDb.googleOAuthClientId = currentDb.googleOAuthClientId;
  newDb.googleOAuthClientSecret = currentDb.googleOAuthClientSecret;

  conn
    .prepare(
      'INSERT INTO profiles (id, name, avatar_color, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(record.id, record.name, record.avatarColor, record.passwordHash ?? null, record.salt ?? null, createdAt);
  conn
    .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
    .run('active_profile_id', id);

  if (passwordHash) {
    unlockedProfileIds.add(id);
  }
  saveDb(newDb, id);
  return toProfileSummary(record);
}

export function switchProfile(profileId: string, password?: string): {
  ok: boolean;
  locked: boolean;
  error?: string;
} {
  const conn = getSqlite();
  const idx = loadProfilesIndex();
  const target = idx.profiles.find((p) => p.id === profileId);
  if (!target) {
    return { ok: false, locked: isActiveProfileLocked(), error: 'Profile not found.' };
  }

  conn
    .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
    .run('active_profile_id', target.id);

  if (!target.passwordHash) {
    return { ok: true, locked: false };
  }
  if (unlockedProfileIds.has(target.id)) {
    return { ok: true, locked: false };
  }
  if (password && target.salt) {
    const check = hashPassword(password, target.salt);
    if (check === target.passwordHash) {
      unlockedProfileIds.add(target.id);
      return { ok: true, locked: false };
    }
    return { ok: false, locked: true, error: 'Incorrect password.' };
  }
  return { ok: true, locked: true };
}

export function unlockActiveProfile(password: string): {
  ok: boolean;
  error?: string;
} {
  const active = getActiveProfileRecord();
  if (!active.passwordHash || !active.salt) {
    return { ok: true };
  }
  const check = hashPassword(password, active.salt);
  if (check !== active.passwordHash) {
    return { ok: false, error: 'Incorrect profile password.' };
  }
  unlockedProfileIds.add(active.id);
  return { ok: true };
}

export function lockActiveProfile(): void {
  const active = getActiveProfileRecord();
  unlockedProfileIds.delete(active.id);
}

export function updateActiveProfile(params: {
  name?: string;
  password?: string;
  removePassword?: boolean;
}): LocalProfileSummary {
  const conn = getSqlite();
  const active = getActiveProfileRecord();

  if (params.name && params.name.trim()) {
    active.name = params.name.trim();
  }
  if (params.removePassword) {
    delete active.passwordHash;
    delete active.salt;
    unlockedProfileIds.delete(active.id);
  } else if (params.password && params.password.trim()) {
    const salt = crypto.randomBytes(16).toString('hex');
    active.salt = salt;
    active.passwordHash = hashPassword(params.password.trim(), salt);
    unlockedProfileIds.add(active.id);
  }

  conn
    .prepare('UPDATE profiles SET name = ?, password_hash = ?, salt = ? WHERE id = ?')
    .run(active.name, active.passwordHash ?? null, active.salt ?? null, active.id);

  return toProfileSummary(active);
}

export function deleteProfile(profileId: string): void {
  const conn = getSqlite();
  const idx = loadProfilesIndex();
  if (idx.profiles.length <= 1) return;
  const remaining = idx.profiles.filter((p) => p.id !== profileId);
  if (idx.activeProfileId === profileId) {
    conn
      .prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)')
      .run('active_profile_id', remaining[0].id);
  }
  unlockedProfileIds.delete(profileId);
  cachedProfileDbs.delete(profileId);
  conn.prepare('DELETE FROM profiles WHERE id = ?').run(profileId);
}

export function loadDb(profileIdOverride?: string): JerryDatabase {
  const conn = getSqlite();
  const profileId = profileIdOverride || getActiveProfileRecord().id;
  const cached = cachedProfileDbs.get(profileId);
  if (cached) return cached;

  const stateRow = conn
    .prepare('SELECT * FROM profile_state WHERE profile_id = ?')
    .get(profileId) as
    | {
        providers_json: string;
        connectors_json: string;
        tasks_json: string;
        agents_json: string;
        artifacts_json: string;
        token_stats_json: string;
        token_settings_json: string;
        prompt_cache_json: string;
        active_chat_id: string;
      }
    | undefined;

  if (stateRow) {
    try {
      const chatRows = conn
        .prepare(
          'SELECT id, title, rolling_summary, created_at, updated_at FROM chats WHERE profile_id = ? ORDER BY seq ASC',
        )
        .all(profileId) as Array<{
        id: string;
        title: string;
        rolling_summary: string;
        created_at: string;
        updated_at: string;
      }>;

      const msgRows = conn
        .prepare(
          'SELECT * FROM chat_messages WHERE profile_id = ? ORDER BY chat_id, seq ASC',
        )
        .all(profileId) as Array<{
        chat_id: string;
        id: string;
        role: 'user' | 'assistant';
        content: string;
        agent_id: string | null;
        tool_calls_json: string | null;
        artifacts_json: string | null;
        scheduled_task_json: string | null;
        metrics_json: string | null;
        created_at: string;
      }>;

      const msgsByChat = new Map<string, ChatMessage[]>();
      for (const r of msgRows) {
        const list = msgsByChat.get(r.chat_id) || [];
        list.push({
          id: r.id,
          role: r.role,
          content: r.content,
          agentId: r.agent_id ?? undefined,
          toolCalls: r.tool_calls_json ? JSON.parse(r.tool_calls_json) : undefined,
          artifacts: r.artifacts_json ? JSON.parse(r.artifacts_json) : undefined,
          scheduledTask: r.scheduled_task_json
            ? JSON.parse(r.scheduled_task_json)
            : undefined,
          metrics: r.metrics_json ? JSON.parse(r.metrics_json) : undefined,
          createdAt: r.created_at,
        });
        msgsByChat.set(r.chat_id, list);
      }

      const chats: ChatSession[] = chatRows.map((c) => ({
        id: c.id,
        title: c.title,
        rollingSummary: c.rolling_summary,
        messages: msgsByChat.get(c.id) || [],
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      }));

      const memRows = conn
        .prepare('SELECT * FROM memories WHERE profile_id = ? ORDER BY updated_at DESC')
        .all(profileId) as Array<{
        id: string;
        key: string;
        value: string;
        category: MemoryItem['category'];
        source: MemoryItem['source'];
        created_at: string;
        updated_at: string | null;
      }>;

      const memories: MemoryItem[] = memRows.map((m) => ({
        id: m.id,
        key: m.key,
        value: m.value,
        category: m.category,
        source: m.source,
        createdAt: m.created_at,
        lastUsedAt: m.updated_at ?? undefined,
      }));

      const secrets = readSecretRecord<Record<string, string>>(
        conn,
        profileId,
        'llm_secrets',
        {},
      );
      const mcpOAuth = readSecretRecord<Record<string, McpOAuthState>>(
        conn,
        profileId,
        'mcp_oauth',
        {},
      );
      const mcpSecrets = readSecretRecord<Record<string, McpCustomSecret>>(
        conn,
        profileId,
        'mcp_secrets',
        {},
      );
      const googleOAuth = readSecretRecord<{
        clientId?: string | null;
        clientSecret?: string | null;
      }>(conn, profileId, 'google_oauth', {});

      const providers = JSON.parse(stateRow.providers_json) as LlmProviderConfig[];
      // Ensure provider UI flags match actual decrypted secrets
      for (const p of providers) {
        if (!p.isLocal) {
          const key = secrets[p.id];
          if (key) {
            p.hasApiKey = true;
            p.apiKeyMasked = maskSecret(key);
          } else if (p.hasApiKey && !key) {
            p.hasApiKey = false;
            p.apiKeyMasked = '';
            p.enabled = false;
          }
        }
      }

      const assembled = normalizeLoadedDb({
        providers,
        secrets,
        mcpOAuth,
        mcpSecrets,
        googleOAuthClientId: googleOAuth.clientId || undefined,
        googleOAuthClientSecret: googleOAuth.clientSecret || undefined,
        connectors: JSON.parse(stateRow.connectors_json) as McpAppConnector[],
        tasks: JSON.parse(stateRow.tasks_json) as ScheduledTask[],
        agents: JSON.parse(stateRow.agents_json) as CustomAgent[],
        artifacts: JSON.parse(stateRow.artifacts_json) as GeneratedArtifact[],
        memories,
        rollingSummary: '',
        chats,
        activeChatId: stateRow.active_chat_id,
        tokenStats: JSON.parse(stateRow.token_stats_json) as TokenSavingsBreakdown,
        tokenSettings: JSON.parse(stateRow.token_settings_json) as TokenSaverSettings,
        messages: [],
        promptCache: JSON.parse(stateRow.prompt_cache_json || '{}'),
      });

      const activeChat = getActiveChat(assembled);
      assembled.rollingSummary = activeChat.rollingSummary;
      assembled.messages = activeChat.messages;

      cachedProfileDbs.set(profileId, assembled);
      return assembled;
    } catch {
      // Fall back to fresh DB below
    }
  }

  const initial = createInitialDb();
  cachedProfileDbs.set(profileId, initial);
  saveDb(initial, profileId);
  return initial;
}

export function saveDb(db: JerryDatabase, profileIdOverride?: string): void {
  const conn = getSqlite();
  const profileId = profileIdOverride || getActiveProfileRecord().id;
  cachedProfileDbs.set(profileId, db);
  writeProfileDbToSqlite(conn, profileId, db);
}

export function toBootstrapState(db: JerryDatabase): JerryBootstrapState {
  const port = Number(process.env.PORT || 4310);
  const idx = loadProfilesIndex();
  const activeProfile = getActiveProfileRecord();
  const locked = isActiveProfileLocked();

  if (locked) {
    return {
      locked: true,
      profiles: idx.profiles.map(toProfileSummary),
      activeProfile: toProfileSummary(activeProfile),
      providers: [],
      connectors: [],
      tasks: [],
      agents: [],
      artifacts: [],
      memories: [],
      rollingSummary: '',
      chats: [],
      activeChatId: '',
      tokenStats: db.tokenStats,
      tokenSettings: db.tokenSettings,
      messages: [],
      googleOAuthConfigured: false,
      oauthCallbackUrl: `http://localhost:${port}/api/oauth/callback`,
    };
  }

  const active = getActiveChat(db);
  return {
    locked: false,
    profiles: idx.profiles.map(toProfileSummary),
    activeProfile: toProfileSummary(activeProfile),
    providers: db.providers,
    connectors: db.connectors,
    tasks: db.tasks,
    agents: db.agents,
    artifacts: db.artifacts,
    memories: db.memories,
    rollingSummary: active.rollingSummary,
    chats: db.chats.map((c) => ({
      id: c.id,
      title: c.title,
      messageCount: c.messages.filter((m) => m.id !== 'msg-welcome').length,
      updatedAt: c.updatedAt,
    })),
    activeChatId: active.id,
    tokenStats: db.tokenStats,
    tokenSettings: db.tokenSettings,
    messages: active.messages.slice(-50),
    googleOAuthConfigured: Boolean(db.googleOAuthClientId),
    oauthCallbackUrl: `http://localhost:${port}/api/oauth/callback`,
  };
}
