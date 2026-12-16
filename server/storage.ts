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
