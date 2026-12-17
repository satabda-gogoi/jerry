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
