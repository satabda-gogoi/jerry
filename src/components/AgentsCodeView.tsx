import React, { useState } from 'react';
import { Bot, Code2, Sparkles, Trash2 } from 'lucide-react';
import type { JerryBootstrapState } from '../../shared/types';
import { api } from '../api';
import { SkillIcon } from './SkillIcon';

interface AgentsCodeViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
}

const DEFAULT_JS_CODE = `// Receives \`input\` string. Runs locally with 0 LLM tokens!
const lines = input.split(',').map(s => s.trim()).filter(Boolean);
return "Formatted Checklist:\\n" + lines.map((l, i) => (i + 1) + ". [ ] " + l).join("\\n");`;

export const AgentsCodeView: React.FC<AgentsCodeViewProps> = ({
  state,
  onStateChange,
}) => {
  const [mode, setMode] = useState<'command' | 'code'>('command');
  const [commandPrompt, setCommandPrompt] = useState('');
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [codeHandler, setCodeHandler] = useState(DEFAULT_JS_CODE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await api.createAgent(
        mode === 'command'
          ? { mode: 'command', name: name || undefined, commandPrompt }
          : { mode: 'code', name, tagline, codeHandler },
      );
      onStateChange(res.state);
      setName('');
      setTagline('');
      setCommandPrompt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create skill');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#24211D]">
          Skills Studio
        </h1>
        <p className="text-sm text-[#6B655D]">
          Use Jerry’s built-in specialist skills, or add your own by commanding the AI in plain English or writing simple JavaScript (0 LLM tokens).
        </p>
      </div>

      {/* Creator Card */}
      <form onSubmit={handleCreate} className="muse-card rounded-3xl p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMode('command')}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition ${
              mode === 'command'
                ? 'bg-[#24211D] text-white'
                : 'bg-[#FAF7F2] border border-[#E2D9CB] text-[#5A544D]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Add by Commanding AI
          </button>
          <button
            type="button"
            onClick={() => setMode('code')}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition ${
              mode === 'code'
                ? 'bg-[#24211D] text-white'
                : 'bg-[#FAF7F2] border border-[#E2D9CB] text-[#5A544D]'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            Add by Simple Code (0 Tokens)
          </button>
        </div>

        {mode === 'command' ? (
          <div className="space-y-3">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Optional skill name (Jerry can auto-name it for you)"
              className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-2.5 text-sm focus:outline-none"
            />
            <textarea
              rows={3}
              value={commandPrompt}
              onChange={(e) => setCommandPrompt(e.target.value)}
              placeholder="Command Jerry: e.g. “Build a skill that turns messy meeting notes into 3-bullet emails and a weekly Google Sheet tracker using minimal tokens.”"
              className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-3 text-sm focus:outline-none"
            />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Skill name (e.g. ChecklistFormatter)"
                className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-2.5 text-sm focus:outline-none"
              />
              <input
                type="text"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                placeholder="Short description"
                className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-2.5 text-sm focus:outline-none"
              />
            </div>
            <textarea
              rows={5}
              value={codeHandler}
              onChange={(e) => setCodeHandler(e.target.value)}
              className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-3 text-xs font-code focus:outline-none"
            />
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-[#FDECE8] px-3 py-2 text-xs text-[#9E3D26]">
            {error}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-full bg-[#24211D] hover:bg-[#3A352F] disabled:opacity-40 text-white px-5 py-2 text-sm font-medium transition"
          >
            {saving ? 'Building Skill…' : 'Save Skill'}
          </button>
        </div>
      </form>

      {/* Skills Roster */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {state.agents.map((ag) => (
          <div
            key={ag.id}
            className="muse-card rounded-3xl p-5 flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-[#F5EFE6] border border-[#E7DFD3] flex items-center justify-center">
                    <SkillIcon iconKey={ag.emoji} className="w-4 h-4 text-[#24211D]" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-[#24211D]">{ag.name}</h3>
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#F5EFE6] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#6B655D]">
                      <Bot className="w-2.5 h-2.5" />
                      {ag.kind}
                    </span>
                  </div>
                </div>
                {ag.kind !== 'builtin' && (
                  <button
                    onClick={async () => onStateChange(await api.deleteAgent(ag.id))}
                    className="p-1.5 rounded-full text-[#8B8175] hover:text-[#B94A32] hover:bg-[#FDECE8]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <p className="text-xs text-[#5A544D]">{ag.tagline}</p>
            </div>
            <div className="text-[11px] text-[#7D756A] pt-2 border-t border-[#F0EAE0] flex justify-between">
              <span>Tier: {ag.preferredTier}</span>
              <span>Runs: {ag.runsCount}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
