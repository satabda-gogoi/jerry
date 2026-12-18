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
