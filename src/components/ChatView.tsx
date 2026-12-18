import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Brain,
  CalendarCheck,
  Check,
  ChevronDown,
  Cpu,
  Download,
  Leaf,
  Plus,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type {
  CustomAgent,
  JerryBootstrapState,
  LlmProviderConfig,
} from '../../shared/types';
import { api } from '../api';
import { MarkdownMessage } from './MarkdownMessage';
import { SkillIcon } from './SkillIcon';

interface ChatViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
}

const QUICK_PROMPTS = [
  'Schedule a Gmail follow-up every Monday at 9am for weekly updates',
  'Create a Google Sheet (.xlsx) budget for Q1 with Software, Ops, Research',
  'Create a Google Doc (.docx) summarizing our Notion project milestones',
  'Search the web for open-source MCP server best practices',
];

export const ChatView: React.FC<ChatViewProps> = ({ state, onStateChange }) => {
  const [prompt, setPrompt] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<{
    chatId: string;
    text: string;
    baselineUserCount: number;
  } | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const agentMenuRef = useRef<HTMLDivElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);

  const serverUserCount = state.messages.filter((m) => m.role === 'user').length;
  const showOptimistic = Boolean(
    pendingPrompt &&
      pendingPrompt.chatId === state.activeChatId &&
      serverUserCount <= pendingPrompt.baselineUserCount,
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages.length, showOptimistic, loading]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (agentMenuRef.current && !agentMenuRef.current.contains(e.target as Node)) {
        setAgentMenuOpen(false);
      }
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const activeProviders: LlmProviderConfig[] = state.providers.filter(
    (p) => p.enabled && (p.isLocal || p.hasApiKey),
  );

  const selectedAgent = state.agents.find((a) => a.id === selectedAgentId);
  const selectedProvider = activeProviders.find((p) => p.id === selectedProviderId);

  const handleSend = async (customText?: string) => {
    const text = (customText ?? prompt).trim();
    if (!text || loading) return;
    setError(null);
    setPendingPrompt({
      chatId: state.activeChatId,
      text,
      baselineUserCount: state.messages.filter((m) => m.role === 'user').length,
    });
    setLoading(true);
    if (!customText) setPrompt('');
    try {
      const res = await api.sendChat({
        prompt: text,
        chatId: state.activeChatId,
        agentId: selectedAgentId || undefined,
        providerId: selectedProviderId || undefined,
      });
      setPendingPrompt(null);
      onStateChange(res.state);
    } catch (err) {
      setPendingPrompt(null);
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const handleClear = async () => {
    const next = await api.clearChat();
    onStateChange(next);
  };

  const activeChat = state.chats.find((c) => c.id === state.activeChatId);

  const handleNewChat = async () => {
    const res = await api.createChat();
    onStateChange(res.state);
  };

  return (
    <div className="flex flex-col h-full max-w-4xl mx-auto">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E7DFD3]">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-2xl font-semibold text-[#24211D]">
              Command Studio
            </h1>
            {activeChat && (
              <span className="rounded-full bg-[#F5EFE6] border border-[#E2D9CB] px-2.5 py-0.5 text-[11px] font-medium text-[#5A544D] max-w-[200px] truncate">
                {activeChat.title}
              </span>
            )}
          </div>
          <p className="text-sm text-[#6B655D]">
            Ask Jerry to schedule Gmail & Calendar, create Google Docs & Sheets, sync Notion/Drive, or search the web.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleNewChat}
            className="inline-flex items-center gap-1 rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white px-3 py-1.5 text-xs font-medium transition"
            title="Start a new chat with separate context"
          >
            <Plus className="w-3.5 h-3.5" />
            New Chat
          </button>

          {/* Skill / Auto-Route Icon Picker */}
          <div ref={agentMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setAgentMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#E2D9CB] hover:bg-[#FAF7F2] px-3 py-1.5 text-xs font-medium text-[#24211D] transition"
            >
              {selectedAgent ? (
                <SkillIcon iconKey={selectedAgent.emoji} className="w-3.5 h-3.5 text-[#E98365]" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-[#E98365]" />
              )}
              <span>
                {selectedAgent ? selectedAgent.name : 'Auto-Route (Jerry)'}
              </span>
              <ChevronDown className="w-3 h-3 text-[#7D756A]" />
            </button>

            {agentMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-60 rounded-2xl bg-white border border-[#E7DFD3] shadow-lg p-1.5 z-30 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAgentId('');
                    setAgentMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs hover:bg-[#FAF7F2] text-left"
                >
                  <span className="flex items-center gap-2 font-medium text-[#24211D]">
                    <Sparkles className="w-3.5 h-3.5 text-[#E98365]" />
                    Auto-Route (Jerry)
                  </span>
                  {!selectedAgentId && <Check className="w-3.5 h-3.5 text-[#3E7A52]" />}
                </button>
                {state.agents.map((ag: CustomAgent) => (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => {
                      setSelectedAgentId(ag.id);
                      setAgentMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs hover:bg-[#FAF7F2] text-left"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <SkillIcon iconKey={ag.emoji} className="w-3.5 h-3.5 text-[#5F9E75] shrink-0" />
                      <span className="truncate font-medium text-[#24211D]">
                        {ag.name}
                      </span>
                      <span className="text-[10px] text-[#8B8175]">
                        ({ag.kind === 'code' ? '0-tok' : ag.preferredTier})
                      </span>
                    </span>
                    {selectedAgentId === ag.id && (
                      <Check className="w-3.5 h-3.5 text-[#3E7A52] shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Model Saver / Provider Icon Picker */}
          <div ref={modelMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setModelMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#E2D9CB] hover:bg-[#FAF7F2] px-3 py-1.5 text-xs font-medium text-[#24211D] transition"
            >
              {selectedProvider ? (
                <Cpu className="w-3.5 h-3.5 text-[#5F9E75]" />
              ) : (
                <Brain className="w-3.5 h-3.5 text-[#5F9E75]" />
              )}
              <span className="max-w-[160px] truncate">
                {selectedProvider
                  ? `${selectedProvider.name} (${selectedProvider.selectedModel})`
                  : 'Smart Model Saver'}
              </span>
              <ChevronDown className="w-3 h-3 text-[#7D756A]" />
            </button>

            {modelMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-72 rounded-2xl bg-white border border-[#E7DFD3] shadow-lg p-1.5 z-30 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedProviderId('');
                    setModelMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs hover:bg-[#FAF7F2] text-left"
                >
                  <span className="flex items-center gap-2 font-medium text-[#24211D]">
                    <Brain className="w-3.5 h-3.5 text-[#5F9E75]" />
                    Smart Model Saver
                  </span>
                  {!selectedProviderId && <Check className="w-3.5 h-3.5 text-[#3E7A52]" />}
                </button>
                {activeProviders.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedProviderId(p.id);
                      setModelMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs hover:bg-[#FAF7F2] text-left"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Cpu className="w-3.5 h-3.5 text-[#8371C7] shrink-0" />
                      <span className="truncate font-medium text-[#24211D]">
                        {p.name} • {p.selectedModel}
                      </span>
                    </span>
                    {selectedProviderId === p.id && (
                      <Check className="w-3.5 h-3.5 text-[#3E7A52] shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            onClick={handleClear}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#F5EFE6] hover:bg-[#ECE3D5] px-3 py-1.5 text-xs font-medium text-[#5A544D] transition"
            title="Clear current chat messages"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Messages (hidden modern scrollbar) */}
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar py-5 space-y-4 pr-1">
        {state.messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[85%] rounded-3xl px-5 py-3.5 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-[#24211D] text-[#FAF7F2] rounded-br-lg'
                  : 'muse-card text-[#24211D] rounded-bl-lg'
              }`}
            >
              {msg.role === 'user' ? (
                <div className="whitespace-pre-wrap">{msg.content}</div>
              ) : (
                <MarkdownMessage content={msg.content} />
              )}

              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {msg.toolCalls.map((tc, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1 rounded-full bg-[#F5EFE6] border border-[#E7DFD3] px-2.5 py-1 text-[11px] font-medium text-[#5A544D]"
                    >
                      <Wrench className="w-3 h-3 text-[#E98365]" />
                      {tc.tool}
                    </span>
                  ))}
                </div>
              )}

              {msg.artifacts && msg.artifacts.length > 0 && (
                <div className="mt-3 space-y-2">
                  {msg.artifacts.map((art) => (
                    <div
                      key={art.id}
                      className="flex items-center justify-between gap-3 rounded-2xl bg-[#EEF7F0] border border-[#CBE7D3] px-3.5 py-2.5"
                    >
                      <div>
                        <div className="text-xs font-semibold text-[#24211D]">
                          {art.title}
                        </div>
                        <div className="text-[11px] text-[#56765F]">
                          {art.previewSummary}
                        </div>
                      </div>
                      <a
                        href={`/api/artifacts/${art.id}/download`}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#24211D] text-white px-3 py-1.5 text-xs font-medium hover:bg-[#3A352F] transition"
                      >
                        <Download className="w-3.5 h-3.5" />
                        .{art.kind}
                      </a>
                    </div>
                  ))}
                </div>
              )}

              {msg.scheduledTask && (
                <div className="mt-3 flex items-center gap-2 rounded-2xl bg-[#FDF4E2] border border-[#F3DBAC] px-3.5 py-2 text-xs text-[#6B5322]">
                  <CalendarCheck className="w-4 h-4 text-[#D69E36] shrink-0" />
                  <span>
                    Scheduled <strong>{msg.scheduledTask.title}</strong> (
                    {msg.scheduledTask.category})
                  </span>
                </div>
              )}

              {msg.metrics && (
                <div className="mt-3 pt-2.5 border-t border-[#EFE8DC] flex flex-wrap items-center gap-2 text-[11px] text-[#6B655D]">
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF7F0] text-[#3E7A52] px-2 py-0.5 font-medium">
                    <Leaf className="w-3 h-3" />
                    Saved {msg.metrics.tokensSaved} tokens
                  </span>
                  <span>
                    Used {msg.metrics.promptTokens + msg.metrics.completionTokens} tok
                  </span>
                  <span>• {msg.metrics.modelUsed}</span>
                  {msg.metrics.cacheHit && (
                    <span className="rounded-full bg-[#FBE3B5]/70 px-2 py-0.5 text-[#785719] font-medium">
                      Cache Hit
                    </span>
                  )}
                  {msg.metrics.toolsSkipped > 0 && (
                    <span>
                      • {msg.metrics.toolsSkipped} MCP schemas pruned
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {showOptimistic && pendingPrompt && (
          <div className="flex justify-end">
            <div className="max-w-[85%] rounded-3xl px-5 py-3.5 text-sm leading-relaxed bg-[#24211D] text-[#FAF7F2] rounded-br-lg whitespace-pre-wrap">
              {pendingPrompt.text}
            </div>
          </div>
        )}

        {loading && (
          <div className="flex justify-start">
            <div className="muse-card rounded-3xl rounded-bl-lg px-5 py-3 text-sm text-[#6B655D] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#E98365] animate-pulse" />
              Jerry is working with pruned tokens…
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="mb-3 rounded-2xl bg-[#FDECE8] border border-[#F5C2B6] px-4 py-2.5 text-xs text-[#9E3D26]">
          {error}
        </div>
      )}

      {!state.providers.some((p) => p.hasApiKey) && (
        <div className="mb-3 rounded-2xl bg-[#FAF6EF] border border-[#E7DFD3] px-4 py-2.5 text-xs text-[#5A544D] flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[#E98365] shrink-0" />
          <span>
            First-time setup: Add your Gemini, OpenAI, or Claude API key in <strong>LLM Vault</strong> (stored encrypted on your device), or connect a local Ollama model.
          </span>
        </div>
      )}

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-2 pb-3">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            onClick={() => handleSend(q)}
            className="text-left rounded-full bg-white hover:bg-[#F5EFE6] border border-[#E7DFD3] px-3.5 py-1.5 text-xs text-[#5A544D] transition"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="muse-card rounded-3xl p-2 flex items-end gap-2"
      >
        <textarea
          rows={2}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder="Tell Jerry what to schedule or create (e.g. “Make a Google Sheet tracker” or “Schedule a Gmail reminder”)…"
          className="flex-1 resize-none bg-transparent px-3 py-2 text-sm text-[#24211D] placeholder:text-[#9A9185] focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !prompt.trim()}
          className="h-10 w-10 rounded-full bg-[#24211D] hover:bg-[#3A352F] disabled:opacity-40 text-white flex items-center justify-center transition shrink-0"
          title="Send to Jerry"
        >
          <ArrowUp className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
