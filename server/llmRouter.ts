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
      modelId = liteModel.id;
      routedToLite = true;
      routingSavedTokensEstimate = 180;
    }
  }

  return { provider, modelId, routedToLite, routingSavedTokensEstimate };
}

async function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  connectorId?: string,
): Promise<{
  output: string;
  artifact?: GeneratedArtifact;
  scheduledTask?: ScheduledTask;
}> {
  const db = loadDb();

  if (connectorId) {
    const output = await callExternalMcpTool(connectorId, name, args);
    return { output };
  }

  if (name === 'create_word_doc') {
    const artifact = await generateWordDoc({
      title: String(args.title || 'Jerry Document'),
      subtitle: args.subtitle ? String(args.subtitle) : undefined,
      sections: Array.isArray(args.sections)
        ? (args.sections as Array<{ heading?: string; body: string }>)
        : [{ body: String(args.body || 'Generated by Jerry.') }],
    });
    db.artifacts.unshift(artifact);
    saveDb(db);
    return {
      output: `Created Word document "${artifact.fileName}" (${artifact.previewSummary}).`,
      artifact,
    };
  }

  if (name === 'create_excel_sheet') {
    const artifact = await generateExcelSheet({
      title: String(args.title || 'Jerry Spreadsheet'),
      sheetName: args.sheetName ? String(args.sheetName) : 'Sheet1',
      headers: Array.isArray(args.headers) ? args.headers.map(String) : ['Item', 'Value'],
      rows: Array.isArray(args.rows)
        ? (args.rows as Array<Array<string | number | boolean>>)
        : [['Sample', '100']],
    });
    db.artifacts.unshift(artifact);
    saveDb(db);
    return {
      output: `Created Excel workbook "${artifact.fileName}" (${artifact.previewSummary}).`,
      artifact,
    };
  }

  if (name === 'schedule_task') {
    const category = (args.category as TaskCategory) || 'workflow';
    const task: ScheduledTask = {
      id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: String(args.title || 'Scheduled Task'),
      category,
      scheduleType: (args.scheduleType as 'once' | 'cron' | 'interval') || 'once',
      cronExpression: args.cronExpression ? String(args.cronExpression) : undefined,
      intervalMinutes: args.intervalMinutes ? Number(args.intervalMinutes) : undefined,
      runAt: args.runAt ? String(args.runAt) : undefined,
      recipientOrChannel: args.recipientOrChannel
        ? String(args.recipientOrChannel)
        : undefined,
      promptOrPayload: String(args.promptOrPayload || ''),
      targetAppId:
        category === 'email'
          ? 'mcp-gmail'
          : category === 'calendar'
            ? 'mcp-calendar'
            : category === 'notion'
              ? 'mcp-notion'
              : category === 'spreadsheet'
                ? 'mcp-google-sheets'
                : 'mcp-google-docs',
      enabled: true,
      status: 'scheduled',
      runCount: 0,
      createdAt: new Date().toISOString(),
    };
    db.tasks.unshift(task);
    saveDb(db);
    syncSchedulerJobs();
    return {
      output: `Scheduled "${task.title}" (${task.category}, ${task.scheduleType}${task.cronExpression ? ` ${task.cronExpression}` : ''}).`,
      scheduledTask: task,
    };
  }

  if (name === 'send_email') {
    const toList = Array.isArray(args.to)
      ? args.to.map(String)
      : args.to
        ? [String(args.to)]
        : [];
    if (toList.length === 0) {
      return { output: 'Please provide at least one recipient email address in "to".' };
    }
    const output = await sendGmailEmail({
      to: toList,
      subject: String(args.subject || '(No Subject)'),
      body: String(args.body || ''),
      draftOnly: Boolean(args.draftOnly),
    });
    return { output };
  }

  if (name === 'summarize_inbox_digest') {
    const output = await listRecentGmailSummary();
    return { output };
  }

  if (name === 'create_calendar_event') {
    const output = await createGoogleCalendarEvent({
      summary: String(args.summary || 'Jerry Event'),
      startIso: String(args.startIso || new Date().toISOString()),
      endIso: args.endIso ? String(args.endIso) : undefined,
      description: args.description ? String(args.description) : undefined,
    });
    return { output };
  }

  if (name === 'web_search') {
    const text = await runBuiltinWebSearch(String(args.query || ''));
    return { output: text };
  }

  if (name === 'fetch_url_compact') {
    const text = await fetchCompactWebpage(String(args.url || ''));
    return { output: text };
  }

  if (name === 'save_memory') {
    const saved = upsertMemory({
      key: String(args.key || 'note'),
      value: String(args.value || ''),
      category:
        (args.category as 'contact' | 'preference' | 'project' | 'fact') || 'fact',
      source: 'ai',
    });
    return { output: `Saved memory "${saved.key}": ${saved.value}` };
  }

  if (name === 'search_memory') {
    const matches = searchPastInteractions(String(args.query || ''));
    if (matches.length === 0) {
      return { output: 'No matching past memories or interactions found.' };
    }
    return {
      output: matches
        .map((m) => `[${m.kind}] ${m.title}: ${m.snippet}`)
        .join('\n'),
    };
  }

  return { output: `Unknown tool ${name}` };
}

function sanitizeGeminiSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (Array.isArray(src.anyOf) && src.anyOf.length > 0) {
    const nonNull = src.anyOf.find(
      (b) => b && typeof b === 'object' && (b as Record<string, unknown>).type !== 'null',
    );
    if (nonNull) {
      return sanitizeGeminiSchema({
        ...(nonNull as Record<string, unknown>),
        description: src.description,
      });
    }
  }

  for (const [key, val] of Object.entries(src)) {
    if (
      key === 'additionalProperties' ||
      key === '$schema' ||
      key === 'default' ||
      key === 'anyOf' ||
      key === 'oneOf'
    ) {
      continue;
    }
    if (key === 'properties' && val && typeof val === 'object') {
      const cleanProps: Record<string, unknown> = {};
      for (const [pKey, pVal] of Object.entries(val as Record<string, unknown>)) {
        cleanProps[pKey] = sanitizeGeminiSchema(pVal);
      }
      out.properties = cleanProps;
    } else if (key === 'items' && val && typeof val === 'object') {
      out.items = sanitizeGeminiSchema(val);
    } else {
      out[key] = val;
    }
  }

  if (!out.type) out.type = 'object';
  return out;
}

async function callGemini(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'model'; text: string }>;
  userPrompt: string;
  tools: ToolDecl[];
}): Promise<{
  text: string;
  promptTokens: number;
  completionTokens: number;
  artifacts: GeneratedArtifact[];
  scheduledTask?: ScheduledTask;
  toolCalls: Array<{ tool: string; summary: string }>;
}> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    params.model,
  )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

  const contents: Array<Record<string, unknown>> = [
    ...params.history.map((h) => ({
      role: h.role,
      parts: [{ text: h.text }],
    })),
    { role: 'user', parts: [{ text: params.userPrompt }] },
  ];

  const toolConfig =
    params.tools.length > 0
      ? [
          {
            functionDeclarations: params.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: sanitizeGeminiSchema(t.parameters),
            })),
          },
        ]
      : undefined;

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  const artifacts: GeneratedArtifact[] = [];
  let scheduledTask: ScheduledTask | undefined;
  const toolCalls: Array<{ tool: string; summary: string }> = [];

  for (let step = 0; step < 5; step++) {
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: params.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 1024,
      },
    };
    if (toolConfig) {
      body.tools = toolConfig;
    }

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const json = (await resp.json()) as Record<string, any>;
    if (!resp.ok) {
      throw new Error(json?.error?.message || `Gemini HTTP ${resp.status}`);
    }

    totalPromptTokens += json?.usageMetadata?.promptTokenCount || 0;
    totalCompletionTokens += json?.usageMetadata?.candidatesTokenCount || 0;

    const candidate = json?.candidates?.[0];
    const parts: Array<Record<string, any>> = candidate?.content?.parts || [];
    const fnCallPart = parts.find((p) => p.functionCall);

    if (!fnCallPart) {
      const text = parts
        .map((p) => p.text || '')
        .join('')
        .trim();

      const hasSearchTool = params.tools.some(
        (t) => t.name === 'tavily_search' || t.name === 'web_search',
      );
      const narratedPendingSearch =
        step < 3 &&
        toolCalls.length === 0 &&
        hasSearchTool &&
        text.length < 220 &&
        /\b(let me|i'?ll|i will|checking|searching|look(ing)? up)\b/i.test(text) &&
        /\b(web|search|online|details|tavily|google)\b/i.test(text);

      if (narratedPendingSearch) {
        contents.push({ role: 'model', parts });
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'Do not wait or narrate. Call tavily_search or web_search right now and then answer completely.',
            },
          ],
        });
        continue;
      }

      return {
        text: text || 'Done!',
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        artifacts,
        scheduledTask,
        toolCalls,
      };
    }

    const fnName = String(fnCallPart.functionCall.name);
    const fnArgs = (fnCallPart.functionCall.args || {}) as Record<string, unknown>;
    const matchedTool = params.tools.find((t) => t.name === fnName);
    const execResult = await executeToolCall(fnName, fnArgs, matchedTool?.connectorId);

    if (execResult.artifact) artifacts.push(execResult.artifact);
    if (execResult.scheduledTask) scheduledTask = execResult.scheduledTask;
    toolCalls.push({ tool: fnName, summary: execResult.output });

    contents.push({ role: 'model', parts });
    contents.push({
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: fnName,
            response: { result: execResult.output },
          },
        },
      ],
    });
  }

  return {
    text: 'Completed tool actions.',
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    artifacts,
    scheduledTask,
    toolCalls,
  };
}

async function callOpenAiCompatible(params: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userPrompt: string;
  tools: ToolDecl[];
}): Promise<{
  text: string;
  promptTokens: number;
  completionTokens: number;
  artifacts: GeneratedArtifact[];
  scheduledTask?: ScheduledTask;
  toolCalls: Array<{ tool: string; summary: string }>;
}> {
  const url = `${params.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: params.systemPrompt },
    ...params.history,
    { role: 'user', content: params.userPrompt },
  ];

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const body: Record<string, unknown> = {
    model: params.model,
    messages,
    temperature: 0.4,
    max_tokens: 1024,
  };

  if (params.tools.length > 0) {
    body.tools = params.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = (await resp.json()) as Record<string, any>;
  if (!resp.ok) {
    throw new Error(json?.error?.message || `OpenAI-compatible HTTP ${resp.status}`);
  }

  const choice = json?.choices?.[0]?.message;
  let promptTokens = json?.usage?.prompt_tokens || estimateTokens(params.userPrompt);
  let completionTokens = json?.usage?.completion_tokens || 0;
  const artifacts: GeneratedArtifact[] = [];
  let scheduledTask: ScheduledTask | undefined;
  const toolCalls: Array<{ tool: string; summary: string }> = [];

  if (choice?.tool_calls?.length) {
    const nextMessages = [...messages, choice];
    for (const tc of choice.tool_calls) {
      const fnName = tc.function?.name;
      const fnArgs = JSON.parse(tc.function?.arguments || '{}');
      const matched = params.tools.find((t) => t.name === fnName);
      const res = await executeToolCall(fnName, fnArgs, matched?.connectorId);
      if (res.artifact) artifacts.push(res.artifact);
      if (res.scheduledTask) scheduledTask = res.scheduledTask;
      toolCalls.push({ tool: fnName, summary: res.output });
      nextMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: res.output,
      });
    }
    const follow = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: params.model, messages: nextMessages, max_tokens: 600 }),
    });
    const followJson = (await follow.json()) as Record<string, any>;
    promptTokens += followJson?.usage?.prompt_tokens || 0;
    completionTokens += followJson?.usage?.completion_tokens || 0;
    return {
      text: followJson?.choices?.[0]?.message?.content || 'Done!',
      promptTokens,
      completionTokens,
      artifacts,
      scheduledTask,
      toolCalls,
    };
  }

  return {
    text: String(choice?.content || 'Done!'),
    promptTokens,
    completionTokens,
    artifacts,
    scheduledTask,
    toolCalls,
  };
}

async function callOllama(params: {
  baseUrl: string;
  model: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userPrompt: string;
}): Promise<{ text: string; promptTokens: number; completionTokens: number }> {
  const url = `${params.baseUrl.replace(/\/+$/, '')}/api/chat`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: params.model,
      stream: false,
      messages: [
        { role: 'system', content: params.systemPrompt },
        ...params.history,
        { role: 'user', content: params.userPrompt },
      ],
    }),
  });
  const json = (await resp.json()) as Record<string, any>;
  if (!resp.ok) {
    throw new Error(json?.error || `Ollama HTTP ${resp.status}`);
  }
  const text = String(json?.message?.content || '');
  return {
    text,
    promptTokens: json?.prompt_eval_count || estimateTokens(params.userPrompt),
    completionTokens: json?.eval_count || estimateTokens(text),
  };
}

async function callAnthropic(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userPrompt: string;
}): Promise<{ text: string; promptTokens: number; completionTokens: number }> {
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: 1024,
      system: params.systemPrompt,
      messages: [...params.history, { role: 'user', content: params.userPrompt }],
    }),
  });
  const json = (await resp.json()) as Record<string, any>;
  if (!resp.ok) {
    throw new Error(json?.error?.message || `Anthropic HTTP ${resp.status}`);
  }
  const text = (json?.content || [])
    .filter((c: any) => c.type === 'text')
    .map((c: any) => c.text)
    .join('');
  return {
    text,
    promptTokens: json?.usage?.input_tokens || estimateTokens(params.userPrompt),
    completionTokens: json?.usage?.output_tokens || estimateTokens(text),
  };
}

export function runUserCodeAgent(codeHandler: string, input: string): string {
  const sandbox = {
    input,
    now: new Date().toISOString(),
    result: '',
    JSON,
    Math,
  };
  const wrapped = `
    (function(input) {
      ${codeHandler}
    })(input)
  `;
  const output = vm.runInNewContext(wrapped, sandbox, { timeout: 1000 });
  return typeof output === 'string' ? output : JSON.stringify(output, null, 2);
}

export async function runJerryTurn(params: {
  prompt: string;
  chatId?: string;
  agentId?: string;
  providerId?: string;
  modelId?: string;
  skipCache?: boolean;
}): Promise<ChatMessage> {
  const startedAt = Date.now();
  const db = loadDb();
  const chat = getActiveChat(db, params.chatId);
  const agent = params.agentId
    ? db.agents.find((a) => a.id === params.agentId)
    : undefined;

  // 1. Custom Code Agent (0 LLM tokens!)
  if (agent && agent.kind === 'code' && agent.codeHandler) {
    const out = runUserCodeAgent(agent.codeHandler, params.prompt);
    agent.runsCount += 1;
    const savedEst = 420;
    db.tokenStats.totalTokensSaved += savedEst;
    db.tokenStats.savedByModelRouting += savedEst;
    db.tokenStats.deterministicRuns += 1;
    db.tokenStats.estimatedUsdSaved += 0.0005;

    const msg: ChatMessage = {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      content: out,
      agentId: agent.id,
      createdAt: new Date().toISOString(),
      metrics: {
        promptTokens: 0,
        completionTokens: 0,
        tokensSaved: savedEst,
        savingsReasons: ['Deterministic JS code agent (0 LLM tokens)'],
        providerName: 'Local Code Runtime',
        modelUsed: agent.name,
        cacheHit: false,
        toolsInjected: 0,
        toolsSkipped: 0,
        latencyMs: Date.now() - startedAt,
      },
    };
    chat.messages.push(msg);
    chat.updatedAt = new Date().toISOString();
    saveDb(db);
    return msg;
  }

  // 1b. Zero-token automatic memory extraction for explicit "remember..." / email facts
  const autoSavedMemories = autoExtractMemoriesDeterministic(params.prompt);
  if (autoSavedMemories.length > 0) {
    db.tokenStats.totalTokensSaved += 90 * autoSavedMemories.length;
    db.tokenStats.deterministicRuns += 1;
    saveDb(db);
  }

  // 2. Token-Saver Semantic Cache Check (scoped per chat so separate chats keep separate context)
  const cacheKey = normalizePromptKey(params.prompt, params.agentId, chat.id);
  if (
    !params.skipCache &&
    db.tokenSettings.enabled &&
    db.tokenSettings.semanticCache &&
    db.promptCache[cacheKey]
  ) {
    const cached = db.promptCache[cacheKey];
    db.tokenStats.totalTokensSaved += cached.savedTokensEstimate;
    db.tokenStats.savedByCache += cached.savedTokensEstimate;
    db.tokenStats.cacheHits += 1;
    db.tokenStats.estimatedUsdSaved += (cached.savedTokensEstimate / 1_000_000) * 0.3;

    const msg: ChatMessage = {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      content: cached.reply,
      agentId: agent?.id,
      createdAt: new Date().toISOString(),
      metrics: {
        promptTokens: 0,
        completionTokens: 0,
        tokensSaved: cached.savedTokensEstimate,
        savingsReasons: ['Exact prompt cache hit (0 LLM tokens spent)'],
        providerName: 'Jerry Token Cache',
        modelUsed: 'cached-response',
        cacheHit: true,
        toolsInjected: 0,
        toolsSkipped: 0,
        latencyMs: Date.now() - startedAt,
      },
    };
    chat.messages.push(msg);
    chat.updatedAt = new Date().toISOString();
    saveDb(db);
    return msg;
  }

  // 3. History Compaction + Lazy Tool Pruning + Smart Tier Routing
  const { provider, modelId, routedToLite, routingSavedTokensEstimate } =
    chooseProviderAndModel(params.prompt, agent, params.providerId, params.modelId);

  const { selected: tools, skippedCount } = selectRelevantTools(
    params.prompt,
    agent,
    db.tokenSettings.enabled && db.tokenSettings.lazyToolPruning,
  );

  const maxTurns = db.tokenSettings.enabled && db.tokenSettings.historyCompaction
    ? db.tokenSettings.maxHistoryTurns
    : 12;

  const rawHistory = chat.messages.filter((m) => m.id !== 'msg-welcome');
  // Exclude the trailing user message that matches current params.prompt (added by /api/chat)
  const fullHistory =
    rawHistory.length > 0 &&
    rawHistory[rawHistory.length - 1].role === 'user' &&
    rawHistory[rawHistory.length - 1].content === params.prompt
      ? rawHistory.slice(0, -1)
      : rawHistory;
  const slicedHistory = fullHistory.slice(-maxTurns);
  const droppedMessages = fullHistory.slice(
    0,
    Math.max(0, fullHistory.length - slicedHistory.length),
  );
  const droppedTurns = droppedMessages.length;

  const rollingDigest = refreshRollingSummary(droppedMessages, chat.id);

  const memoryRecallEnabled =
    db.tokenSettings.enabled && db.tokenSettings.memoryRecall !== false;
  const { selected: recalledMemories, skippedCount: prunedMemories } =
    memoryRecallEnabled
      ? selectRelevantMemories(params.prompt, 4)
      : { selected: [], skippedCount: db.memories?.length || 0 };

  const compactHistory = slicedHistory.map((m) => ({
    role: m.role,
    text:
      db.tokenSettings.enabled && db.tokenSettings.historyCompaction
        ? m.content.slice(0, 260)
        : m.content,
  }));

  const memoryBlock =
    recalledMemories.length > 0
      ? `\nRelevant memories:\n${recalledMemories
          .map((m) => `- [${m.category}] ${m.key}: ${m.value}`)
          .join('\n')}`
      : '';
  const digestBlock = rollingDigest ? `\n${rollingDigest}` : '';

  const systemPrompt = [
    agent?.systemPrompt ||
      'You are Jerry, a helpful, token-frugal AI assistant for scheduling Gmail emails and Calendar events, creating Google Docs (.docx) and Google Sheets (.xlsx), syncing Notion & Google Drive, and searching the web.',
    'Be concise, warm, and action-oriented. Never say you are about to check the web or run a tool without calling that tool in the same response. Use tavily_search or web_search immediately for new, unfamiliar, or real-time facts.',
    memoryBlock,
    digestBlock,
  ]
    .filter(Boolean)
    .join(' ');

  const apiKey = db.secrets[provider.id];
  let resultText = '';
  let promptTokens = 0;
  let completionTokens = 0;
  let artifacts: GeneratedArtifact[] = [];
  let scheduledTask: ScheduledTask | undefined;
  let toolCalls: Array<{ tool: string; summary: string }> = [];

  if (provider.kind === 'gemini') {
    if (!apiKey) throw new Error('Missing Gemini API key in LLM Vault.');
    const res = await callGemini({
      apiKey,
      model: modelId,
      systemPrompt,
      history: compactHistory.map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        text: h.text,
      })),
      userPrompt: params.prompt,
      tools,
    });
    resultText = res.text;
    promptTokens = res.promptTokens;
    completionTokens = res.completionTokens;
    artifacts = res.artifacts;
    scheduledTask = res.scheduledTask;
    toolCalls = res.toolCalls;
  } else if (provider.kind === 'ollama') {
    const res = await callOllama({
      baseUrl: provider.baseUrl || 'http://localhost:11434',
      model: modelId,
      systemPrompt,
      history: compactHistory.map((h) => ({
        role: h.role,
        content: h.text,
      })),
      userPrompt: params.prompt,
    });
    resultText = res.text;
    promptTokens = res.promptTokens;
    completionTokens = res.completionTokens;
  } else if (provider.kind === 'anthropic') {
    if (!apiKey) throw new Error('Missing Anthropic API key.');
    const res = await callAnthropic({
      apiKey,
      model: modelId,
      systemPrompt,
      history: compactHistory.map((h) => ({
        role: h.role,
        content: h.text,
      })),
      userPrompt: params.prompt,
    });
    resultText = res.text;
    promptTokens = res.promptTokens;
    completionTokens = res.completionTokens;
  } else {
    const baseUrl =
      provider.baseUrl ||
      (provider.kind === 'openai'
        ? 'https://api.openai.com/v1'
        : provider.kind === 'groq'
          ? 'https://api.groq.com/openai/v1'
          : 'http://localhost:1234/v1');
    const res = await callOpenAiCompatible({
      baseUrl,
      apiKey,
      model: modelId,
      systemPrompt,
      history: compactHistory.map((h) => ({
        role: h.role,
        content: h.text,
      })),
      userPrompt: params.prompt,
      tools,
    });
    resultText = res.text;
    promptTokens = res.promptTokens;
    completionTokens = res.completionTokens;
    artifacts = res.artifacts;
    scheduledTask = res.scheduledTask;
    toolCalls = res.toolCalls;
  }

  // Compute exact token savings breakdown
  const pruningSaved = skippedCount * 115 + prunedMemories * 25;
  const compactionSaved = droppedTurns * 95;
  const routingSaved = routedToLite ? routingSavedTokensEstimate : 0;
  const totalSaved = pruningSaved + compactionSaved + routingSaved;

  const savingsReasons: string[] = [];
  if (skippedCount > 0) {
    savingsReasons.push(`Pruned ${skippedCount} unused MCP tool schemas (-${skippedCount * 115} tok)`);
  }
  if (prunedMemories > 0) {
    savingsReasons.push(`Skipped ${prunedMemories} unrelated memories (-${prunedMemories * 25} tok)`);
  }
  if (recalledMemories.length > 0) {
    savingsReasons.push(`Recalled ${recalledMemories.length} relevant memory item(s)`);
  }
  if (compactionSaved > 0) {
    savingsReasons.push(`Compacted ${droppedTurns} older chat turns (-${compactionSaved} tok)`);
  }
  if (routedToLite) {
    savingsReasons.push(`Routed to lite model ${modelId} (-${routingSaved} tok eq.)`);
  }

  db.tokenStats.totalPromptTokens += promptTokens;
  db.tokenStats.totalCompletionTokens += completionTokens;
  db.tokenStats.totalTokensSaved += totalSaved;
  db.tokenStats.savedByToolPruning += pruningSaved;
  db.tokenStats.savedByCompaction += compactionSaved;
  db.tokenStats.savedByModelRouting += routingSaved;
  db.tokenStats.estimatedUsdSaved += (totalSaved / 1_000_000) * 0.35;

  if (agent) agent.runsCount += 1;

  // Store pure text Q&A in cache (skip caching file-creation/schedule side effects)
  if (artifacts.length === 0 && !scheduledTask && toolCalls.length === 0) {
    db.promptCache[cacheKey] = {
      reply: resultText,
      createdAt: new Date().toISOString(),
      savedTokensEstimate: Math.max(120, promptTokens + completionTokens),
    };
  }

  const assistantMsg: ChatMessage = {
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    role: 'assistant',
    content: resultText,
    agentId: agent?.id,
    artifacts: artifacts.length > 0 ? artifacts : undefined,
    scheduledTask,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    createdAt: new Date().toISOString(),
    metrics: {
      promptTokens,
      completionTokens,
      tokensSaved: totalSaved,
      savingsReasons,
      providerName: provider.name,
      modelUsed: modelId,
      cacheHit: false,
      toolsInjected: tools.length,
      toolsSkipped: skippedCount,
      latencyMs: Date.now() - startedAt,
    },
  };

  chat.messages.push(assistantMsg);
  chat.updatedAt = new Date().toISOString();
  saveDb(db);
  return assistantMsg;
}
