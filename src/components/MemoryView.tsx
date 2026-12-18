import React, { useState } from 'react';
import {
  Brain,
  History,
  Leaf,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import type { JerryBootstrapState, MemoryCategory } from '../../shared/types';
import { api } from '../api';

interface MemoryViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
}

const CAT_BADGE: Record<MemoryCategory, { label: string; cls: string }> = {
  contact: { label: 'Contact', cls: 'bg-[#FDECE8] text-[#9E3D26]' },
  preference: { label: 'Preference', cls: 'bg-[#EEF7F0] text-[#3E7A52]' },
  project: { label: 'Project', cls: 'bg-[#EFEAFB] text-[#5C49A3]' },
  fact: { label: 'Fact', cls: 'bg-[#FDF4E2] text-[#8E6518]' },
};

export const MemoryView: React.FC<MemoryViewProps> = ({ state, onStateChange }) => {
  const [keyInput, setKeyInput] = useState('');
  const [valueInput, setValueInput] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('contact');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{
    kind: string;
    title: string;
    snippet: string;
    timestamp: string;
  }> | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim() || !valueInput.trim()) return;
    const res = await api.saveMemory({
      key: keyInput.trim(),
      value: valueInput.trim(),
      category,
    });
    onStateChange(res.state);
    setKeyInput('');
    setValueInput('');
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.searchMemory(searchQuery);
    setSearchResults(res.matches);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#24211D]">
          Long-Term Memory & Past Recall
        </h1>
        <p className="text-sm text-[#6B655D]">
          Jerry remembers contacts, preferences, and past interactions locally—and recalls only relevant items per prompt to save tokens.
        </p>
      </div>

      {/* Zero-Token Search Past Interactions */}
      <form
        onSubmit={handleSearch}
        className="muse-card rounded-3xl p-5 space-y-3 bg-gradient-to-br from-[#FFFFFF] to-[#EEF7F0]/50"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
            <Search className="w-4 h-4 text-[#5F9E75]" />
            Search Past Interactions & Files
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF7F0] text-[#3E7A52] px-3 py-1 text-xs font-medium">
            <Leaf className="w-3.5 h-3.5" />
            0 LLM tokens spent
          </span>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search past chats, contacts, scheduled emails, or generated docs…"
            className="flex-1 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-2.5 text-sm focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white px-5 py-2 text-sm font-medium transition"
          >
            Search
          </button>
        </div>

        {searchResults && (
          <div className="pt-2 space-y-2">
            {searchResults.length === 0 ? (
              <div className="text-xs text-[#7D756A]">No matching past items found.</div>
            ) : (
              searchResults.map((r, i) => (
                <div
                  key={i}
                  className="rounded-2xl bg-[#FAF7F2] border border-[#E7DFD3] px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#24211D]">
                      [{r.kind}] {r.title}
                    </span>
                    <span className="text-[10px] text-[#8B8175]">
                      {new Date(r.timestamp).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-[#5A544D] mt-1">{r.snippet}</p>
                </div>
              ))
            )}
          </div>
        )}
      </form>

      {/* Rolling Conversation Digest */}
      {state.rollingSummary && (
        <div className="muse-card rounded-3xl p-4 flex items-start justify-between gap-3 bg-[#FDF9F1]">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#7D5A18]">
              <History className="w-3.5 h-3.5" />
              Rolling Digest of Older Chat Turns
            </div>
            <p className="text-xs text-[#5A544D]">{state.rollingSummary}</p>
          </div>
          <button
            onClick={async () => onStateChange(await api.clearRollingSummary())}
            className="text-xs text-[#8B8175] hover:text-[#9E3D26] px-2 py-1"
          >
            Clear
          </button>
        </div>
      )}

      {/* Add Memory Card */}
      <form onSubmit={handleSave} className="muse-card rounded-3xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
          <Brain className="w-4 h-4 text-[#E98365]" />
          Teach Jerry a Fact, Contact, or Preference
        </div>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="Label (e.g. manager_email)"
            className="md:col-span-3 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as MemoryCategory)}
            className="md:col-span-2 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3 py-2.5 text-xs focus:outline-none"
          >
            <option value="contact">Contact</option>
            <option value="preference">Preference</option>
            <option value="project">Project</option>
            <option value="fact">Fact</option>
          </select>
          <input
            type="text"
            value={valueInput}
            onChange={(e) => setValueInput(e.target.value)}
            placeholder="Value (e.g. Alice's email is alice@company.com)"
            className="md:col-span-5 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          />
          <button
            type="submit"
            disabled={!keyInput.trim() || !valueInput.trim()}
            className="md:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-2xl bg-[#24211D] hover:bg-[#3A352F] disabled:opacity-40 text-white px-4 py-2.5 text-xs font-semibold transition"
          >
            <Plus className="w-3.5 h-3.5" />
            Save
          </button>
        </div>
      </form>

      {/* Saved Memories Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {state.memories.length === 0 ? (
          <div className="md:col-span-2 muse-card-warm rounded-3xl p-8 text-center text-sm text-[#7D756A]">
            No long-term memories yet. Tell Jerry in chat (e.g. “Remember my manager’s email is alice@co.com”) or add one above!
          </div>
        ) : (
          state.memories.map((mem) => {
            const b = CAT_BADGE[mem.category];
            return (
              <div
                key={mem.id}
                className="muse-card rounded-3xl p-4 flex items-start justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${b.cls}`}
                    >
                      {b.label}
                    </span>
                    <span className="font-code text-xs font-semibold text-[#24211D]">
                      {mem.key}
                    </span>
                    <span className="text-[10px] text-[#8B8175]">
                      via {mem.source}
                    </span>
                  </div>
                  <p className="text-xs text-[#5A544D]">{mem.value}</p>
                </div>
                <button
                  onClick={async () =>
                    onStateChange(await api.deleteMemory(mem.id))
                  }
                  className="p-1.5 rounded-full text-[#8B8175] hover:text-[#B94A32] hover:bg-[#FDECE8] transition"
                  title="Forget memory"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
