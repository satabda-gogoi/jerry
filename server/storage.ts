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
