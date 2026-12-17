import vm from 'node:vm';
import type {
  ChatMessage,
  ChatTurnMetric,
  CustomAgent,
  GeneratedArtifact,
  LlmProviderConfig,
  ScheduledTask,
  TaskCategory,
} from '../shared/types.js';
import {
  generateExcelSheet,
  generateWordDoc,
} from './generators.js';
import {
  callExternalMcpTool,
  createGoogleCalendarEvent,
  fetchCompactWebpage,
  listRecentGmailSummary,
  runBuiltinWebSearch,
  sendGmailEmail,
} from './mcpManager.js';
import {
  autoExtractMemoriesDeterministic,
  refreshRollingSummary,
  searchPastInteractions,
  selectRelevantMemories,
  upsertMemory,
} from './memoryManager.js';
import { syncSchedulerJobs } from './scheduler.js';
import { getActiveChat, loadDb, saveDb } from './storage.js';

interface ToolDecl {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  connectorId?: string;
}

const ALL_BUILTIN_TOOLS: ToolDecl[] = [
  {
    name: 'create_word_doc',
    description: 'Create a formatted Google Doc / Word (.docx) document.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        subtitle: { type: 'string' },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              heading: { type: 'string' },
              body: { type: 'string' },
            },
            required: ['body'],
          },
        },
      },
      required: ['title', 'sections'],
    },
  },
  {
    name: 'create_excel_sheet',
    description: 'Create a Google Sheet / Excel (.xlsx) workbook.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        sheetName: { type: 'string' },
        headers: { type: 'array', items: { type: 'string' } },
        rows: {
          type: 'array',
          items: { type: 'array', items: { type: 'string' } },
        },
      },
      required: ['title', 'headers', 'rows'],
    },
  },
  {
    name: 'schedule_task',
    description:
      'Schedule an email, Google Calendar event, Notion sync, or recurring Doc/Sheet task.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        category: {
          type: 'string',
          enum: [
            'email',
            'document',
            'spreadsheet',
            'calendar',
            'notion',
            'workflow',
          ],
        },
        scheduleType: { type: 'string', enum: ['once', 'cron', 'interval'] },
        cronExpression: {
          type: 'string',
          description: '5-field cron like "0 9 * * 1" for Mondays 9am',
        },
        intervalMinutes: { type: 'number' },
        runAt: { type: 'string', description: 'ISO timestamp for one-time schedule' },
        recipientOrChannel: {
          type: 'string',
          description: 'Email address, Calendar, or Notion page',
        },
        promptOrPayload: { type: 'string' },
      },
      required: ['title', 'category', 'scheduleType', 'promptOrPayload'],
    },
  },
  {
    name: 'send_email',
    description:
      'Send an email immediately or save a draft using the connected Gmail account.',
    parameters: {
      type: 'object',
      properties: {
        to: {
          type: 'array',
          items: { type: 'string' },
          description: 'Recipient email addresses',
        },
        subject: { type: 'string' },
        body: { type: 'string', description: 'Plain text email body' },
        draftOnly: {
          type: 'boolean',
          description: 'Set true to create a draft instead of sending immediately',
        },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'summarize_inbox_digest',
    description: 'Read and summarize the latest 5 emails in the connected Gmail inbox.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'create_calendar_event',
    description: 'Create an event in the connected Google Calendar.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Event title' },
        startIso: { type: 'string', description: 'ISO 8601 start timestamp' },
        endIso: { type: 'string', description: 'Optional ISO 8601 end timestamp' },
        description: { type: 'string' },
      },
      required: ['summary', 'startIso'],
    },
  },
  {
    name: 'web_search',
    description: 'Search the web using built-in zero-key search.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'fetch_url_compact',
    description: 'Fetch clean compact text from a webpage URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
      },
      required: ['url'],
    },
  },
  {
    name: 'save_memory',
    description:
      'Save a short long-term user fact, contact email, preference, or project detail.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Short snake_case label' },
        value: { type: 'string', description: 'Concise fact to remember' },
        category: {
          type: 'string',
          enum: ['contact', 'preference', 'project', 'fact'],
        },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'search_memory',
    description:
      'Search past interactions, saved memories, scheduled tasks, and created files.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
      required: ['query'],
    },
  },
];

function normalizePromptKey(
  prompt: string,
  agentId?: string,
  chatId?: string,
): string {
  return `${chatId || 'default'}::${agentId || 'default'}::${prompt.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function selectRelevantTools(
  prompt: string,
  agent: CustomAgent | undefined,
  lazyPruning: boolean,
): { selected: ToolDecl[]; skippedCount: number } {
  const db = loadDb();
  const connectedIds = new Set(
    db.connectors.filter((c) => c.connected).map((c) => c.id),
  );

  // Gather built-in + live external MCP tools (skipping tools already handled natively)
  const available: ToolDecl[] = [...ALL_BUILTIN_TOOLS];
  const builtinNames = new Set(ALL_BUILTIN_TOOLS.map((t) => t.name));
  for (const conn of db.connectors) {
    if (!conn.connected) continue;
    // Google Workspace tools already have lean built-in schemas + MCP/REST fallback;
    // only inject external discovered tools for non-Google remote MCPs (Notion, Tavily, Custom MCPs)
    if (conn.mcpUrl?.includes('googleapis.com')) continue;
    if (conn.transport === 'streamable-http' || conn.transport === 'sse' || conn.transport === 'stdio') {
      for (const t of conn.tools) {
        if (!builtinNames.has(t.name) && !available.some((a) => a.name === t.name)) {
          available.push({
            name: t.name,
            description: t.description.slice(0, 120),
            parameters: (t.inputSchema as Record<string, unknown>) || {
              type: 'object',
              properties: {},
            },
            connectorId: conn.id,
          });
        }
      }
    }
  }

  // Filter out tools whose parent built-in connector is disconnected;
  // local .docx and .xlsx generators remain available in Command Studio out of the box.
  const activePool = available.filter((tool) => {
    if (tool.name === 'web_search' || tool.name === 'fetch_url_compact') {
      return connectedIds.has('mcp-web-search');
    }
    if (tool.name === 'send_email' || tool.name === 'summarize_inbox_digest') {
      return connectedIds.has('mcp-gmail');
    }
    if (tool.name === 'create_calendar_event') {
      return connectedIds.has('mcp-calendar');
    }
    return true;
  });

  if (!lazyPruning) {
    return { selected: activePool, skippedCount: 0 };
  }

  const lower = prompt.toLowerCase();
  const picked = new Set<string>();

  if (/doc|word|docx|report|memo|letter|brief|contract|google doc/.test(lower)) {
    picked.add('create_word_doc');
  }
  if (/excel|sheet|xlsx|spreadsheet|csv|table|budget|tracker|finance|google sheet/.test(lower)) {
    picked.add('create_excel_sheet');
  }
  if (/schedule|every |cron|remind/.test(lower)) {
    picked.add('schedule_task');
  }
  if (/email|mail|gmail|send.*to|draft|inbox/.test(lower)) {
    if (activePool.some((p) => p.name === 'send_email')) picked.add('send_email');
    if (/inbox|unread|summary|summarize|digest|recent/.test(lower)) {
      if (activePool.some((p) => p.name === 'summarize_inbox_digest')) {
        picked.add('summarize_inbox_digest');
      }
    }
  }
  if (/calendar|meeting|event|book|appointment|invite/.test(lower)) {
    if (activePool.some((p) => p.name === 'create_calendar_event')) {
      picked.add('create_calendar_event');
    }
  }
  const isQuestionOrInfoQuery =
    /search|google|look up|lookup|find|online|web|news|latest|today|current|recent|price|release|what is|what's|whats|who is|who's|what are|who are|tell me|explain|define|overview|details|info|about|compare|vs\b|review|verify|check\b|\?/.test(
      lower,
    );
  const isBareGreeting = /^(hi|hello|hey|ok|okay|thanks|thank you|bye|yo|sup)[!.\s]*$/i.test(
    lower,
  );

  if (isQuestionOrInfoQuery || (picked.size === 0 && !isBareGreeting)) {
    if (activePool.some((p) => p.name === 'web_search')) {
      picked.add('web_search');
    }
    if (activePool.some((p) => p.name === 'tavily_search')) {
      picked.add('tavily_search');
    }
  }
  if (/http|https|url|website|scrape|fetch|summarize link|read page/.test(lower)) {
    if (activePool.some((p) => p.name === 'fetch_url_compact')) picked.add('fetch_url_compact');
    if (activePool.some((p) => p.name === 'tavily_extract')) picked.add('tavily_extract');
  }
  if (/remember|save this|note that|don't forget|preference|my email|alias/.test(lower)) {
    picked.add('save_memory');
  }
  if (/earlier|past|previous|last time|we discussed|did i|history|forgot|search memory/.test(lower)) {
    picked.add('search_memory');
  }
  if (agent && agent.allowedTools.length > 0) {
    for (const t of agent.allowedTools) {
      if (activePool.some((p) => p.name === t)) picked.add(t);
    }
  }

  // Include connected remote MCP tools when user mentions that app
  for (const conn of db.connectors) {
    if (!conn.connected || conn.transport === 'builtin') continue;
    const keyWord = conn.name.toLowerCase().split(' ')[0];
    if (lower.includes(conn.name.toLowerCase()) || lower.includes(keyWord)) {
      for (const t of conn.tools) {
        if (activePool.some((p) => p.name === t.name)) picked.add(t.name);
      }
    }
  }

  const selected = activePool.filter((t) => picked.has(t.name));
  const skippedCount = Math.max(0, activePool.length - selected.length);
  return { selected, skippedCount };
}

function chooseProviderAndModel(
  prompt: string,
  agent: CustomAgent | undefined,
  requestedProviderId?: string,
  requestedModelId?: string,
): {
  provider: LlmProviderConfig;
  modelId: string;
  routedToLite: boolean;
  routingSavedTokensEstimate: number;
} {
  const db = loadDb();
  const enabled = db.providers.filter((p) => p.enabled && (p.isLocal || p.hasApiKey));
  if (enabled.length === 0) {
    throw new Error(
      'No active LLM configured yet. Add an API key in LLM Vault or enable Ollama/LM Studio.',
    );
  }

  let provider =
    (requestedProviderId && enabled.find((p) => p.id === requestedProviderId)) ||
    enabled.find((p) => p.isDefault) ||
    enabled[0];

  let modelId = requestedModelId || provider.selectedModel;
  let routedToLite = false;
  let routingSavedTokensEstimate = 0;

  if (db.tokenSettings.enabled && db.tokenSettings.smartTierRouting && !requestedModelId) {
    const wordCount = prompt.trim().split(/\s+/).length;
    const isComplex =
      /analyze|architect|compare|strategy|multi-step|complex|refactor|deep/.test(
        prompt.toLowerCase(),
      ) || wordCount > 65;

    const wantTier =
      agent?.preferredTier && agent.preferredTier !== 'auto'
        ? agent.preferredTier
        : isComplex
          ? 'balanced'
          : 'lite';

    const liteModel = provider.models.find((m) => m.tier === 'lite' || m.tier === 'local');
    if (wantTier === 'lite' && liteModel && liteModel.id !== modelId) {
