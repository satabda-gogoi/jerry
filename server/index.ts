import path from 'node:path';
import fs from 'node:fs';
import type { Server } from 'node:http';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import type {
  CustomAgent,
  LlmProviderConfig,
  McpAppConnector,
  McpTransportKind,
  MemoryCategory,
  ScheduledTask,
  TaskCategory,
} from '../shared/types.js';
import {
  generateExcelSheet,
  generateWordDoc,
} from './generators.js';
import { runJerryTurn, runUserCodeAgent } from './llmRouter.js';
import {
  completeOAuthCallback,
  disconnectMcpConnector,
  startMcpConnectionOrOAuth,
} from './mcpManager.js';
import { searchPastInteractions, upsertMemory } from './memoryManager.js';
import {
  executeScheduledTaskNow,
  stopSchedulerJobs,
  syncSchedulerJobs,
} from './scheduler.js';
import {
  createChatSession,
  createProfile,
  deleteProfile,
  getActiveChat,
  getOutputsDir,
  loadDb,
  lockActiveProfile,
  maskSecret,
  saveDb,
  switchProfile,
  toBootstrapState,
  unlockActiveProfile,
  updateActiveProfile,
} from './storage.js';

export function createJerryApp(options?: {
  distDir?: string;
  onOAuthComplete?: (payload: {
    ok: boolean;
    connectorId?: string;
    message: string;
  }) => void;
}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, name: 'Jerry Agentic Platform', version: '0.1.0' });
});

app.get('/api/bootstrap', (_req, res) => {
  const db = loadDb();
  res.json(toBootstrapState(db));
});

  app.post('/api/chat', async (req, res) => {
    try {
      const { prompt, chatId, agentId, providerId, modelId, skipCache } =
        req.body as {
          prompt?: string;
          chatId?: string;
          agentId?: string;
          providerId?: string;
          modelId?: string;
          skipCache?: boolean;
        };
      if (!prompt || !prompt.trim()) {
        res.status(400).json({ error: 'Prompt is required.' });
        return;
      }

      const db = loadDb();
      const chat = getActiveChat(db, chatId);
      const userMsg = {
        id: `msg-${Date.now()}-u`,
        role: 'user' as const,
        content: prompt.trim(),
        agentId,
        createdAt: new Date().toISOString(),
      };
      // Auto-title new chats from first user message
      const priorUserCount = chat.messages.filter((m) => m.role === 'user').length;
      if (priorUserCount === 0 || chat.title === 'New Chat' || chat.title === 'Studio Session') {
        const clean = prompt.trim().replace(/\s+/g, ' ');
        chat.title = clean.length > 38 ? `${clean.slice(0, 38)}…` : clean;
      }
      chat.messages.push(userMsg);
      chat.updatedAt = new Date().toISOString();
      saveDb(db);

      const assistantMsg = await runJerryTurn({
        prompt: prompt.trim(),
        chatId: chat.id,
        agentId,
        providerId,
        modelId,
        skipCache,
      });

      const refreshed = loadDb();
      res.json({
        userMessage: userMsg,
        assistantMessage: assistantMsg,
        state: toBootstrapState(refreshed),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process message',
      });
    }
  });

  app.post('/api/chat/clear', (_req, res) => {
    const db = loadDb();
    const chat = getActiveChat(db);
    chat.messages = chat.messages.slice(0, 1);
    chat.rollingSummary = '';
    chat.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json(toBootstrapState(db));
  });

  app.post('/api/chats', (req, res) => {
    const { title } = (req.body || {}) as { title?: string };
    const db = loadDb();
    const created = createChatSession(title?.trim() || 'New Chat');
    db.chats.unshift(created);
    db.activeChatId = created.id;
    saveDb(db);
    res.json({ chat: created, state: toBootstrapState(db) });
  });

  app.post('/api/chats/:id/select', (req, res) => {
    const db = loadDb();
    const found = db.chats.find((c) => c.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Chat not found.' });
      return;
    }
    db.activeChatId = found.id;
    saveDb(db);
    res.json(toBootstrapState(db));
  });

  app.delete('/api/chats/:id', (req, res) => {
    const db = loadDb();
    db.chats = db.chats.filter((c) => c.id !== req.params.id);
    if (db.chats.length === 0) {
      const fresh = createChatSession('New Chat');
      db.chats = [fresh];
    }
    if (!db.chats.some((c) => c.id === db.activeChatId)) {
      db.activeChatId = db.chats[0].id;
    }
    saveDb(db);
    res.json(toBootstrapState(db));
  });

app.post('/api/connectors/:id/toggle', async (req, res) => {
  try {
    const db = loadDb();
    const conn = db.connectors.find((c) => c.id === req.params.id);
    if (!conn) {
      res.status(404).json({ error: 'Connector not found.' });
      return;
    }

    if (conn.connected) {
      await disconnectMcpConnector(conn);
      saveDb(db);
      res.json({ action: 'disconnected', connector: conn, state: toBootstrapState(db) });
      return;
    }

    const port = Number(process.env.PORT || 4310);
    const redirectUri = `http://localhost:${port}/api/oauth/callback`;
    const flow = await startMcpConnectionOrOAuth(conn, redirectUri);
    saveDb(db);
    res.json({ ...flow, state: toBootstrapState(db) });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to start connection',
    });
  }
});

app.post('/api/connectors/:id/auth', async (req, res) => {
  try {
    const db = loadDb();
    const conn = db.connectors.find((c) => c.id === req.params.id);
    if (!conn) {
      res.status(404).json({ error: 'Connector not found.' });
      return;
    }
    const { bearerToken, oauthClientId, oauthClientSecret } = req.body as {
      bearerToken?: string;
      oauthClientId?: string;
      oauthClientSecret?: string;
    };

    db.mcpSecrets = db.mcpSecrets || {};
    const current = db.mcpSecrets[conn.id] || {};
    if (bearerToken?.trim()) {
      current.bearerToken = bearerToken.trim();
      conn.authType = 'bearer';
      conn.hasAuthCredentials = true;
    }
    if (oauthClientId?.trim()) {
      current.oauthClientId = oauthClientId.trim();
      if (oauthClientSecret?.trim()) {
        current.oauthClientSecret = oauthClientSecret.trim();
      }
      conn.authType = 'oauth';
      conn.hasAuthCredentials = true;
    }
    db.mcpSecrets[conn.id] = current;
    saveDb(db);

    const port = Number(process.env.PORT || 4310);
    const redirectUri = `http://localhost:${port}/api/oauth/callback`;
    const flow = await startMcpConnectionOrOAuth(conn, redirectUri);
    saveDb(db);
    res.json({ ...flow, state: toBootstrapState(db) });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to authorize connector',
    });
  }
});

app.post('/api/connectors/custom', async (req, res) => {
  try {
    const {
      name,
      linkOrCommand,
      authType,
      bearerToken,
      customHeaders,
      oauthClientId,
      oauthClientSecret,
    } = req.body as {
      name?: string;
      linkOrCommand?: string;
      authType?: 'oauth' | 'bearer' | 'headers' | 'none';
      bearerToken?: string;
      customHeaders?: Record<string, string>;
      oauthClientId?: string;
      oauthClientSecret?: string;
    };

    if (!linkOrCommand || !linkOrCommand.trim()) {
      res.status(400).json({ error: 'MCP server URL or command is required.' });
      return;
    }

    const raw = linkOrCommand.trim();
    let transport: McpTransportKind = 'streamable-http';
    let mcpUrl: string | undefined;
    let mcpCommand: string | undefined;
    let mcpArgs: string[] | undefined;

    if (/^https?:\/\//i.test(raw)) {
      mcpUrl = raw;
      transport = raw.toLowerCase().includes('/sse') ? 'sse' : 'streamable-http';
    } else {
      const parts = raw.split(/\s+/);
      transport = 'stdio';
      mcpCommand = parts[0];
      mcpArgs = parts.slice(1);
    }

    const db = loadDb();
    const hasCreds = Boolean(
      bearerToken?.trim() ||
        oauthClientId?.trim() ||
        (customHeaders && Object.keys(customHeaders).length > 0),
    );
    // Avoid creating duplicate custom cards if user retries same URL
    const existing = mcpUrl
      ? db.connectors.find((c) => c.isCustom && c.mcpUrl === mcpUrl)
      : undefined;
    const id = existing?.id || `mcp-custom-${Date.now()}`;

    const connector: McpAppConnector = existing || {
      id,
      name:
        (name || '').trim() ||
        (mcpUrl ? new URL(mcpUrl).hostname : mcpCommand || 'Custom MCP'),
      category: 'custom',
      description: `Custom ${transport.toUpperCase()} MCP (${raw})`,
      icon: 'Plug',
      accentColor: '#D6CCF7',
      transport,
      mcpUrl,
      mcpCommand,
      mcpArgs,
      requiresApiKey: false,
      connected: false,
      connectionModeLabel:
        authType === 'oauth' || (!hasCreds && transport !== 'stdio' && authType !== 'none')
          ? 'Custom MCP • OAuth Setup'
          : hasCreds
            ? 'Custom MCP • Auth Credentials Saved'
            : 'Custom MCP',
      tools: [],
      isCustom: true,
      authType: authType || (hasCreds ? 'bearer' : 'oauth'),
      hasAuthCredentials: hasCreds,
    };

    if (existing) {
      if (name?.trim()) existing.name = name.trim();
      if (authType) existing.authType = authType;
      if (hasCreds) existing.hasAuthCredentials = true;
    } else {
      db.connectors.unshift(connector);
    }

    if (hasCreds) {
      db.mcpSecrets = db.mcpSecrets || {};
      db.mcpSecrets[id] = {
        ...(db.mcpSecrets[id] || {}),
        ...(bearerToken?.trim() ? { bearerToken: bearerToken.trim() } : {}),
        ...(oauthClientId?.trim() ? { oauthClientId: oauthClientId.trim() } : {}),
        ...(oauthClientSecret?.trim()
          ? { oauthClientSecret: oauthClientSecret.trim() }
          : {}),
        ...(customHeaders && Object.keys(customHeaders).length > 0
          ? { customHeaders }
          : {}),
      };
    }
    saveDb(db);

    const port = Number(process.env.PORT || 4310);
    const redirectUri = `http://localhost:${port}/api/oauth/callback`;
    const flow = await startMcpConnectionOrOAuth(connector, redirectUri);
    saveDb(db);
    res.json({ ...flow, state: toBootstrapState(db) });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to connect custom MCP',
    });
  }
});

app.delete('/api/connectors/:id', async (req, res) => {
  const db = loadDb();
  const idx = db.connectors.findIndex((c) => c.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Connector not found' });
    return;
  }
  await disconnectMcpConnector(db.connectors[idx]);
  db.connectors.splice(idx, 1);
  if (db.mcpSecrets?.[req.params.id]) {
    delete db.mcpSecrets[req.params.id];
  }
  saveDb(db);
  res.json(toBootstrapState(db));
});

app.post('/api/oauth/google-config', (req, res) => {
  const { clientId, clientSecret } = req.body as {
    clientId?: string;
    clientSecret?: string;
  };
  if (!clientId || !clientId.trim()) {
    res.status(400).json({ error: 'Google OAuth Client ID is required.' });
    return;
  }
  const db = loadDb();
  db.googleOAuthClientId = clientId.trim();
  if (clientSecret && clientSecret.trim()) {
    db.googleOAuthClientSecret = clientSecret.trim();
  }
  saveDb(db);
  res.json(toBootstrapState(db));
});

app.get('/api/oauth/callback', async (req, res) => {
  const result = await completeOAuthCallback({
    code: typeof req.query.code === 'string' ? req.query.code : undefined,
    state: typeof req.query.state === 'string' ? req.query.state : undefined,
    error: typeof req.query.error === 'string' ? req.query.error : undefined,
    errorDescription:
      typeof req.query.error_description === 'string'
        ? req.query.error_description
        : undefined,
  });

  const payload = JSON.stringify({
    type: 'jerry-oauth-complete',
    ok: result.ok,
    connectorId: result.connectorId,
    message: result.message,
  });

  options?.onOAuthComplete?.({
    ok: result.ok,
    connectorId: result.connectorId,
    message: result.message,
  });

  res.status(result.ok ? 200 : 400).send(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Jerry App Connection</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #FAF7F2; color: #24211D; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
      .card { background: #fff; border: 1px solid #E7DFD3; border-radius: 24px; padding: 28px 32px; max-width: 420px; text-align: center; box-shadow: 0 4px 16px rgba(0,0,0,0.05); }
      h1 { font-size: 20px; margin: 0 0 8px; }
      p { font-size: 14px; color: #5A544D; margin: 0 0 18px; }
      button { background: #24211D; color: #fff; border: 0; border-radius: 999px; padding: 10px 20px; cursor: pointer; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${result.ok ? 'Connected!' : 'Authorization Failed'}</h1>
      <p>${result.message.replace(/</g, '&lt;')}</p>
      <button onclick="window.close()">Close Window</button>
    </div>
    <script>
      if (window.opener) {
        window.opener.postMessage(${payload}, '*');
      }
      if (${result.ok ? 'true' : 'false'}) {
        setTimeout(() => window.close(), 1200);
      }
    </script>
  </body>
</html>`);
});

app.post('/api/providers/ollama/detect', async (req, res) => {
  const db = loadDb();
  const ollama = db.providers.find((p) => p.id === 'ollama');
  if (!ollama) {
    res.status(404).json({ error: 'Ollama provider not found' });
    return;
  }
  const baseUrl = (req.body?.baseUrl || ollama.baseUrl || 'http://localhost:11434').replace(
    /\/+$/,
    '',
  );
  try {
    const resp = await fetch(`${baseUrl}/api/tags`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      models?: Array<{ name: string }>;
    };
    const found = (data.models || []).map((m) => ({
      id: m.name,
      label: `${m.name} (Local Open-Source)`,
      tier: 'local' as const,
      costPer1MTokensUsd: 0,
      supportsTools: true,
    }));
    if (found.length > 0) {
      ollama.models = found;
      ollama.selectedModel = found[0].id;
    }
    ollama.baseUrl = baseUrl;
    ollama.enabled = true;
    saveDb(db);
    res.json({ ok: true, count: found.length, state: toBootstrapState(db) });
  } catch (err) {
    res.status(200).json({
      ok: false,
      error: `Could not reach Ollama at ${baseUrl} (${err instanceof Error ? err.message : String(err)}). Start Ollama locally and try again.`,
      state: toBootstrapState(db),
    });
  }
});

app.post('/api/providers/custom', (req, res) => {
  const { name, baseUrl, modelId, apiKey, isOpenSource } = req.body as {
    name?: string;
    baseUrl?: string;
    modelId?: string;
    apiKey?: string;
    isOpenSource?: boolean;
  };
  if (!name || !baseUrl || !modelId) {
    res.status(400).json({ error: 'Name, Base URL, and Model ID are required.' });
    return;
  }
  const db = loadDb();
  const id = `custom-llm-${Date.now()}`;
  const trimmedKey = (apiKey || '').trim();
  if (trimmedKey) {
    db.secrets[id] = trimmedKey;
  }
  const provider: LlmProviderConfig = {
    id,
    name: name.trim(),
    kind: 'custom',
    isOpenSource: isOpenSource ?? true,
    isLocal: /localhost|127\.0\.0\.1/.test(baseUrl),
    baseUrl: baseUrl.trim(),
    hasApiKey: Boolean(trimmedKey),
    apiKeyMasked: trimmedKey ? maskSecret(trimmedKey) : '',
    enabled: true,
    selectedModel: modelId.trim(),
    models: [
      {
        id: modelId.trim(),
        label: modelId.trim(),
        tier: 'local',
        costPer1MTokensUsd: 0,
        supportsTools: true,
      },
    ],
  };
  db.providers.push(provider);
  saveDb(db);
  res.json(toBootstrapState(db));
});

app.post('/api/providers/:id', (req, res) => {
  const db = loadDb();
  const provider = db.providers.find((p) => p.id === req.params.id);
  if (!provider) {
    res.status(404).json({ error: 'Provider not found.' });
    return;
  }

  const { apiKey, clearKey, baseUrl, selectedModel, enabled, setDefault } = req.body as {
    apiKey?: string;
    clearKey?: boolean;
    baseUrl?: string;
    selectedModel?: string;
    enabled?: boolean;
    setDefault?: boolean;
  };

  if (clearKey) {
    delete db.secrets[provider.id];
    provider.hasApiKey = false;
    provider.apiKeyMasked = '';
    if (!provider.isLocal) provider.enabled = false;
  } else if (typeof apiKey === 'string' && apiKey.trim()) {
    db.secrets[provider.id] = apiKey.trim();
    provider.hasApiKey = true;
    provider.apiKeyMasked = maskSecret(apiKey.trim());
    provider.enabled = true;
  }

  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    provider.baseUrl = baseUrl.trim();
  }
  if (typeof selectedModel === 'string' && selectedModel.trim()) {
    provider.selectedModel = selectedModel.trim();
  }
  if (typeof enabled === 'boolean') {
    provider.enabled = enabled;
  }
  if (setDefault) {
    for (const p of db.providers) {
      p.isDefault = p.id === provider.id;
    }
    provider.enabled = true;
  }

  saveDb(db);
  res.json(toBootstrapState(db));
});

app.post('/api/tasks', (req, res) => {
  const {
    title,
    category,
    scheduleType,
    cronExpression,
    intervalMinutes,
    runAt,
    recipientOrChannel,
    promptOrPayload,
  } = req.body as Partial<ScheduledTask>;

  if (!title || !promptOrPayload) {
    res.status(400).json({ error: 'Title and payload/prompt are required.' });
    return;
  }

  const db = loadDb();
  const cat = (category as TaskCategory) || 'email';
  const task: ScheduledTask = {
    id: `task-${Date.now()}`,
    title: title.trim(),
    category: cat,
    scheduleType: scheduleType || 'once',
    cronExpression: cronExpression?.trim() || undefined,
    intervalMinutes: intervalMinutes || undefined,
    runAt: runAt || undefined,
    recipientOrChannel: recipientOrChannel?.trim() || undefined,
    promptOrPayload: promptOrPayload.trim(),
    targetAppId:
      cat === 'email'
        ? 'mcp-gmail'
        : cat === 'calendar'
          ? 'mcp-calendar'
          : cat === 'notion'
            ? 'mcp-notion'
            : cat === 'spreadsheet'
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
  res.json({ task, state: toBootstrapState(db) });
});

app.post('/api/tasks/:id/run', async (req, res) => {
  try {
    const task = await executeScheduledTaskNow(req.params.id);
    const db = loadDb();
    res.json({ task, state: toBootstrapState(db) });
  } catch (err) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'Task not found',
    });
  }
});

app.post('/api/tasks/:id/toggle', (req, res) => {
  const db = loadDb();
  const task = db.tasks.find((t) => t.id === req.params.id);
  if (!task) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }
  task.enabled = !task.enabled;
  task.status = task.enabled ? 'scheduled' : 'paused';
  saveDb(db);
  syncSchedulerJobs();
  res.json({ task, state: toBootstrapState(db) });
});

app.delete('/api/tasks/:id', (req, res) => {
  const db = loadDb();
  db.tasks = db.tasks.filter((t) => t.id !== req.params.id);
  saveDb(db);
  syncSchedulerJobs();
  res.json(toBootstrapState(db));
});

app.post('/api/agents', async (req, res) => {
  const { mode, name, emoji, tagline, systemPrompt, codeHandler, commandPrompt } =
    req.body as {
      mode: 'command' | 'code';
      name?: string;
      emoji?: string;
      tagline?: string;
      systemPrompt?: string;
      codeHandler?: string;
      commandPrompt?: string;
    };

  const db = loadDb();

  if (mode === 'code') {
    if (!name || !codeHandler) {
      res.status(400).json({ error: 'Agent name and JS code handler are required.' });
      return;
    }
    // Quick syntax validation
    try {
      runUserCodeAgent(codeHandler, 'test');
    } catch (err) {
      res.status(400).json({
        error: `Code validation error: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    const agent: CustomAgent = {
      id: `agent-${Date.now()}`,
      name: name.trim(),
      emoji: emoji || 'code',
      tagline: tagline?.trim() || 'Zero-token custom JS agent',
      kind: 'code',
      preferredTier: 'lite',
      systemPrompt: 'Custom JS code agent',
      codeHandler,
      allowedTools: [],
      createdAt: new Date().toISOString(),
      runsCount: 0,
    };
    db.agents.push(agent);
    saveDb(db);
    res.json({ agent, state: toBootstrapState(db) });
    return;
  }

  // Command mode: compile natural language command into a custom agent!
  const command = (commandPrompt || '').trim();
  if (!command) {
    res.status(400).json({ error: 'Please describe the agent you want to create.' });
    return;
  }

  let derivedName = name?.trim() || 'CustomHelper';
  let derivedTagline = command.slice(0, 56);
  let derivedEmoji = emoji || 'sparkles';
  let derivedPrompt = `You are a specialized Jerry agent. ${command}. Be concise to save tokens.`;

  // Try compact Gemini generation if available
  const geminiKey = db.secrets.gemini;
  if (geminiKey) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(
          geminiKey,
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Turn this user request into a compact JSON object {"name":"2-word name","icon":"one of: sparkles, calendar, file-text, leaf, bot, code","tagline":"short 5-word tagline","systemPrompt":"concise system instruction"}:\n"${command}"`,
                  },
                ],
              },
            ],
            generationConfig: {
              responseMimeType: 'application/json',
              maxOutputTokens: 200,
            },
          }),
        },
      );
      if (resp.ok) {
        const json = (await resp.json()) as any;
        const txt = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const parsed = JSON.parse(txt);
        if (parsed.name) derivedName = parsed.name;
        if (parsed.icon) derivedEmoji = parsed.icon;
        if (parsed.tagline) derivedTagline = parsed.tagline;
        if (parsed.systemPrompt) derivedPrompt = parsed.systemPrompt;
        db.tokenStats.totalPromptTokens += json?.usageMetadata?.promptTokenCount || 0;
        db.tokenStats.totalCompletionTokens +=
          json?.usageMetadata?.candidatesTokenCount || 0;
      }
    } catch {
      // Fallback gracefully
    }
  }

  const agent: CustomAgent = {
    id: `agent-${Date.now()}`,
    name: derivedName,
    emoji: derivedEmoji,
    tagline: derivedTagline,
    kind: 'command',
    preferredTier: 'lite',
    systemPrompt: derivedPrompt,
    allowedTools: ['schedule_task', 'create_word_doc', 'create_excel_sheet', 'web_search'],
    createdAt: new Date().toISOString(),
    runsCount: 0,
  };
  db.agents.push(agent);
  saveDb(db);
  res.json({ agent, state: toBootstrapState(db) });
});

app.delete('/api/agents/:id', (req, res) => {
  const db = loadDb();
  db.agents = db.agents.filter((a) => a.id !== req.params.id || a.kind === 'builtin');
  saveDb(db);
  res.json(toBootstrapState(db));
});

app.post('/api/artifacts/quick', async (req, res) => {
  try {
    const { kind, title, content } = req.body as {
      kind: 'docx' | 'xlsx';
      title: string;
      content: string;
    };
    const db = loadDb();
    let artifact;

    if (kind === 'docx') {
      artifact = await generateWordDoc({
        title: title || 'Jerry Google Doc',
        sections: [{ heading: 'Overview', body: content || 'Drafted in Jerry Studio.' }],
      });
    } else {
      const lines = (content || 'Item,Value\nLaunch Tasks,100')
        .split(/\r?\n/)
        .map((l) => l.split(',').map((c) => c.trim()))
        .filter((r) => r.length > 0 && r[0]);
      const headers = lines[0] || ['Item', 'Notes'];
      const rows = lines.slice(1);
      artifact = await generateExcelSheet({
        title: title || 'Jerry Google Sheet',
        headers,
        rows: rows.length > 0 ? rows : [['Row 1', 'Ready']],
      });
    }

    db.artifacts.unshift(artifact);
    // Direct studio creation spends 0 LLM tokens!
    db.tokenStats.totalTokensSaved += 350;
    db.tokenStats.deterministicRuns += 1;
    db.tokenStats.estimatedUsdSaved += 0.0004;
    saveDb(db);
    res.json({ artifact, state: toBootstrapState(db) });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to create file',
    });
  }
});

  app.get('/api/artifacts/:id/download', (req, res) => {
    const db = loadDb();
    const artifact = db.artifacts.find((a) => a.id === req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found' });
      return;
    }
    const filePath = path.join(getOutputsDir(), artifact.fileName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'File missing from disk' });
      return;
    }
    res.download(filePath, artifact.fileName);
  });

  app.post('/api/token-settings', (req, res) => {
    const db = loadDb();
    db.tokenSettings = { ...db.tokenSettings, ...req.body };
    saveDb(db);
    res.json(toBootstrapState(db));
  });

  app.post('/api/memories', (req, res) => {
    const { key, value, category } = req.body as {
      key?: string;
      value?: string;
      category?: MemoryCategory;
    };
    if (!key?.trim() || !value?.trim()) {
      res.status(400).json({ error: 'Memory key and value are required.' });
      return;
    }
    const item = upsertMemory({
      key: key.trim(),
      value: value.trim(),
      category: category || 'fact',
      source: 'user',
    });
    res.json({ memory: item, state: toBootstrapState(loadDb()) });
  });

  app.delete('/api/memories/:id', (req, res) => {
    const db = loadDb();
    db.memories = (db.memories || []).filter((m) => m.id !== req.params.id);
    saveDb(db);
    res.json(toBootstrapState(db));
  });

  app.post('/api/memories/search', (req, res) => {
    const { query } = req.body as { query?: string };
    const matches = searchPastInteractions(query || '');
    res.json({ matches });
  });

  app.post('/api/memories/clear-summary', (_req, res) => {
    const db = loadDb();
    const chat = getActiveChat(db);
    chat.rollingSummary = '';
    saveDb(db);
    res.json(toBootstrapState(db));
  });

  app.delete('/api/artifacts/:id', (req, res) => {
    const db = loadDb();
    const art = db.artifacts.find((a) => a.id === req.params.id);
    if (art) {
      const p = path.join(getOutputsDir(), art.fileName);
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
      db.artifacts = db.artifacts.filter((a) => a.id !== req.params.id);
      saveDb(db);
    }
    res.json(toBootstrapState(db));
  });

  app.post('/api/profiles', (req, res) => {
    const { name, password } = req.body as { name?: string; password?: string };
    if (!name || !name.trim()) {
      res.status(400).json({ error: 'Profile name is required.' });
      return;
    }
    createProfile({ name: name.trim(), password });
    res.json(toBootstrapState(loadDb()));
  });

  app.post('/api/profiles/:id/switch', (req, res) => {
    const { password } = (req.body || {}) as { password?: string };
    const result = switchProfile(req.params.id, password);
    if (!result.ok) {
      res.status(401).json({ error: result.error || 'Cannot switch profile.' });
      return;
    }
    res.json(toBootstrapState(loadDb()));
  });

  app.post('/api/profiles/unlock', (req, res) => {
    const { password } = (req.body || {}) as { password?: string };
    const result = unlockActiveProfile(password || '');
    if (!result.ok) {
      res.status(401).json({ error: result.error || 'Incorrect password.' });
      return;
    }
    res.json(toBootstrapState(loadDb()));
  });

  app.post('/api/profiles/lock', (_req, res) => {
    lockActiveProfile();
    res.json(toBootstrapState(loadDb()));
  });

  app.post('/api/profiles/update', (req, res) => {
    const { name, password, removePassword } = req.body as {
      name?: string;
      password?: string;
      removePassword?: boolean;
    };
    updateActiveProfile({ name, password, removePassword });
    res.json(toBootstrapState(loadDb()));
  });

  app.delete('/api/profiles/:id', (req, res) => {
    deleteProfile(req.params.id);
    res.json(toBootstrapState(loadDb()));
  });

  // Serve built frontend in production / Electron
  const distDir = options?.distDir || path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

export async function startJerryServer(options?: {
  port?: number;
  distDir?: string;
  dataDir?: string;
  envPath?: string;
  onOAuthComplete?: (payload: {
    ok: boolean;
    connectorId?: string;
    message: string;
  }) => void;
}): Promise<{ server: Server; port: number; stop: () => Promise<void> }> {
  if (options?.envPath && fs.existsSync(options.envPath)) {
    dotenv.config({ path: options.envPath, override: false });
  } else if (process.env.JERRY_PACKAGED !== '1') {
    dotenv.config({ path: '.env.local', override: false });
    dotenv.config({ override: false });
  }
  if (options?.dataDir) {
    process.env.JERRY_DATA_DIR = options.dataDir;
  }
  const port = options?.port ?? Number(process.env.PORT || 4310);
  process.env.PORT = String(port);

  const app = createJerryApp({
    distDir: options?.distDir,
    onOAuthComplete: options?.onOAuthComplete,
  });

  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      loadDb();
      syncSchedulerJobs();
      console.log(`Jerry API running at http://localhost:${port}`);
      resolve({
        server,
        port,
        stop: () =>
          new Promise<void>((res) => {
            stopSchedulerJobs();
            server.close(() => res());
          }),
      });
    });
    server.on('error', reject);
  });
}

if (process.env.JERRY_EMBEDDED !== '1') {
  void startJerryServer();
}
