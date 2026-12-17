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
