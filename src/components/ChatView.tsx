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
