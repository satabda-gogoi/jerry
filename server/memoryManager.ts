import type { ChatMessage, MemoryCategory, MemoryItem } from '../shared/types.js';
import { getActiveChat, loadDb, saveDb } from './storage.js';

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'have',
  'what',
  'when',
  'where',
  'which',
  'about',
  'into',
  'your',
  'mine',
  'jerry',
  'please',
  'can',
  'you',
  'will',
  'would',
  'could',
  'should',
  'tell',
  'make',
  'send',
  'email',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

export function upsertMemory(params: {
  key: string;
  value: string;
  category?: MemoryCategory;
  source?: 'user' | 'auto' | 'ai';
}): MemoryItem {
  const db = loadDb();
  const cleanKey = params.key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'note';
  const cleanVal = params.value.trim().slice(0, 220);

  const existing = db.memories.find((m) => m.key === cleanKey);
  if (existing) {
    existing.value = cleanVal;
    if (params.category) existing.category = params.category;
    if (params.source) existing.source = params.source;
    existing.lastUsedAt = new Date().toISOString();
    saveDb(db);
    return existing;
  }

  const item: MemoryItem = {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    key: cleanKey,
    value: cleanVal,
    category: params.category || 'fact',
    source: params.source || 'auto',
    createdAt: new Date().toISOString(),
  };
  db.memories.unshift(item);
  saveDb(db);
  return item;
}

/**
 * Zero-token deterministic extraction of explicit user facts/contacts/preferences
 * so Jerry remembers key details without burning LLM tokens.
 */
export function autoExtractMemoriesDeterministic(prompt: string): MemoryItem[] {
  const saved: MemoryItem[] = [];
  const trimmed = prompt.trim();

  // Pattern 1: "Remember that X" / "Remember my X" / "Note that X"
  const remMatch = trimmed.match(
    /^(?:please\s+)?(?:remember|note|keep in mind)(?:\s+that)?\s+(.{6,200})$/i,
  );
  if (remMatch) {
    const fact = remMatch[1].trim();
    const isContact = /@|\bemail\b|\bphone\b|\bmanager\b|\bboss\b/i.test(fact);
    const isPref = /\bprefer\b|\balways\b|\btone\b|\bformat\b|\bstyle\b/i.test(fact);
    const keyHint = fact
      .split(/\s+/)
      .slice(0, 3)
      .join('_');
    saved.push(
      upsertMemory({
        key: keyHint,
        value: fact,
        category: isContact ? 'contact' : isPref ? 'preference' : 'fact',
        source: 'auto',
      }),
    );
  }

  // Pattern 2: "<Role/Person>'s email is foo@bar.com" or "my email is foo@bar.com"
  const emailFact = trimmed.match(
    /\b(my|[a-z]{2,20}(?:'s)?(?:\s+[a-z]{2,20})?)\s+email(?:\s+address)?\s+is\s+([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i,
  );
  if (emailFact) {
    const who = emailFact[1].toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const addr = emailFact[2];
    saved.push(
      upsertMemory({
        key: `${who}_email`,
        value: `${emailFact[1]} email is ${addr}`,
        category: 'contact',
        source: 'auto',
      }),
    );
  }

  return saved;
}

/**
 * Token-First selective recall: only injects memories whose keywords overlap the prompt
 * (plus at most 1 compact preference), skipping unrelated memories to save tokens.
 */
export function selectRelevantMemories(
  prompt: string,
  maxItems = 4,
): { selected: MemoryItem[]; skippedCount: number } {
  const db = loadDb();
  if (!db.memories || db.memories.length === 0) {
    return { selected: [], skippedCount: 0 };
  }

  const queryTokens = new Set(tokenize(prompt));
  const askAll = /\b(remember|memory|memories|forgot|earlier|previous|past|who is|what is my)\b/i.test(
    prompt,
  );

  const scored = db.memories.map((m) => {
    const memTokens = tokenize(`${m.key.replace(/_/g, ' ')} ${m.value} ${m.category}`);
    let score = 0;
    for (const t of memTokens) {
      if (queryTokens.has(t)) score += 2;
    }
    if (askAll) score += 1;
    if (m.category === 'preference') score += 0.5;
    return { m, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const selected = scored
    .filter((s) => s.score >= 1)
    .slice(0, maxItems)
    .map((s) => s.m);

  const now = new Date().toISOString();
  for (const m of selected) {
    m.lastUsedAt = now;
  }
  if (selected.length > 0) saveDb(db);

  return {
    selected,
    skippedCount: Math.max(0, db.memories.length - selected.length),
  };
}

/**
 * Compresses turns that fell outside the recent compaction window into a compact
 * rolling digest (<= 320 chars) with zero extra LLM calls.
 */
export function refreshRollingSummary(
  droppedMessages: ChatMessage[],
  chatId?: string,
): string {
  const db = loadDb();
  const chat = getActiveChat(db, chatId);
  if (droppedMessages.length === 0) {
    return chat.rollingSummary || '';
  }

  const userSnippets = droppedMessages
    .filter((m) => m.role === 'user')
    .slice(-4)
    .map((m) => m.content.replace(/\s+/g, ' ').trim().slice(0, 65));

  if (userSnippets.length > 0) {
    const digest = `Earlier topics: ${userSnippets.join(' | ')}`.slice(0, 320);
    if (digest !== chat.rollingSummary) {
      chat.rollingSummary = digest;
      saveDb(db);
    }
  }
  return chat.rollingSummary || '';
}

export interface PastSearchMatch {
  kind: 'memory' | 'message' | 'task' | 'artifact';
  title: string;
  snippet: string;
  timestamp: string;
}

export function searchPastInteractions(query: string): PastSearchMatch[] {
  const db = loadDb();
  const tokens = tokenize(query);
  const qLower = query.trim().toLowerCase();
  const results: Array<{ score: number; item: PastSearchMatch }> = [];

  const scoreText = (text: string): number => {
    const lower = text.toLowerCase();
    let s = qLower && lower.includes(qLower) ? 4 : 0;
    for (const t of tokens) {
      if (lower.includes(t)) s += 2;
    }
    return s;
  };

  for (const m of db.memories || []) {
    const s = scoreText(`${m.key} ${m.value} ${m.category}`);
    if (s > 0 || !qLower) {
      results.push({
        score: s + 1,
        item: {
          kind: 'memory',
          title: `${m.key} (${m.category})`,
          snippet: m.value,
          timestamp: m.createdAt,
        },
      });
    }
  }

  const allMessages = (db.chats || []).flatMap((c) =>
    c.messages.map((m) => ({ ...m, chatTitle: c.title })),
  );
  for (const msg of allMessages) {
    if (msg.id === 'msg-welcome') continue;
    const s = scoreText(msg.content);
    if (s > 0) {
      results.push({
        score: s,
        item: {
          kind: 'message',
          title: `${msg.role === 'user' ? 'You asked' : 'Jerry replied'} (${msg.chatTitle})`,
          snippet: msg.content.slice(0, 200),
          timestamp: msg.createdAt,
        },
      });
    }
  }

  for (const t of db.tasks || []) {
    const s = scoreText(`${t.title} ${t.promptOrPayload} ${t.lastResult || ''}`);
    if (s > 0) {
      results.push({
        score: s,
        item: {
          kind: 'task',
          title: `Scheduled: ${t.title}`,
          snippet: t.lastResult || t.promptOrPayload,
          timestamp: t.lastRunAt || t.createdAt,
        },
      });
    }
  }

  for (const a of db.artifacts || []) {
    const s = scoreText(`${a.title} ${a.fileName} ${a.previewSummary}`);
    if (s > 0) {
      results.push({
        score: s,
        item: {
          kind: 'artifact',
          title: `File: ${a.fileName}`,
          snippet: a.previewSummary,
          timestamp: a.createdAt,
        },
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, 6).map((r) => r.item);
}
