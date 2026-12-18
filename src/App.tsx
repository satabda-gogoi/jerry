import React, { useEffect, useState } from 'react';
import {
  Brain,
  CalendarClock,
  ChevronDown,
  FileText,
  KeyRound,
  Lock,
  MessageSquare,
  MessageSquareHeart,
  Plug,
  Plus,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { JerryBootstrapState } from '../shared/types';
import { api } from './api';
import { AgentsCodeView } from './components/AgentsCodeView';
import { ChatView } from './components/ChatView';
import { JerryLogo } from './components/JerryLogo';
import { LlmVaultView } from './components/LlmVaultView';
import { McpAppsView } from './components/McpAppsView';
import { MemoryView } from './components/MemoryView';
import { SchedulerView } from './components/SchedulerView';
import { SettingsView } from './components/SettingsView';
import { StudioFilesView } from './components/StudioFilesView';
import {
  applyTheme,
  getStoredTheme,
  initThemeSystem,
  type ThemeMode,
} from './theme';

type TabKey =
  | 'chat'
  | 'apps'
  | 'scheduler'
  | 'files'
  | 'memory'
  | 'agents'
  | 'vault'
  | 'settings';

export function App() {
  const [tab, setTab] = useState<TabKey>('chat');
  const [state, setState] = useState<JerryBootstrapState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [studioHovered, setStudioHovered] = useState(false);
  const [unlockPass, setUnlockPass] = useState('');
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());

  useEffect(() => {
    return initThemeSystem();
  }, []);

  const handleThemeChange = (next: ThemeMode) => {
    setTheme(next);
    applyTheme(next);
  };

  useEffect(() => {
    api
      .bootstrap()
      .then(setState)
      .catch((err) =>
        setLoadError(err instanceof Error ? err.message : 'Failed to load Jerry'),
      );

    const timer = setInterval(() => {
      api
        .bootstrap()
        .then(setState)
        .catch(() => {});
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  if (loadError) {
    return (
      <div className="min-h-screen muse-paper-bg flex items-center justify-center p-6">
        <div className="muse-card rounded-3xl p-8 max-w-md text-center space-y-3">
          <JerryLogo size={48} className="mx-auto" />
          <h2 className="font-display text-xl font-semibold">
            Jerry API is waking up
          </h2>
          <p className="text-sm text-[#6B655D]">{loadError}</p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="min-h-screen muse-paper-bg flex items-center justify-center">
        <JerryLogo size={88} className="animate-pulse" />
      </div>
    );
  }

  if (state.locked) {
    return (
      <div className="min-h-screen muse-paper-bg flex items-center justify-center p-6">
        <div className="muse-card rounded-3xl p-7 max-w-md w-full space-y-5">
          <JerryLogo variant="wordmark" size={56} className="mx-auto" />
          <div className="flex items-center gap-3">
            <JerryLogo size={42} />
            <div>
              <h2 className="font-display text-xl font-semibold text-[#24211D]">
                {state.activeProfile.name}
              </h2>
              <p className="text-xs text-[#6B655D] flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Enter profile password to unlock workspace
              </p>
            </div>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setUnlockErr(null);
              try {
                const next = await api.unlockProfile(unlockPass);
                setState(next);
                setUnlockPass('');
              } catch (err) {
                setUnlockErr(
                  err instanceof Error ? err.message : 'Incorrect password',
                );
              }
            }}
            className="space-y-3"
          >
            <input
              type="password"
              autoFocus
              value={unlockPass}
              onChange={(e) => setUnlockPass(e.target.value)}
              placeholder="Profile password"
              className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-4 py-2.5 text-sm focus:outline-none"
            />
            {unlockErr && (
              <div className="text-xs text-[#9E3D26]">{unlockErr}</div>
            )}
            <button
              type="submit"
              className="w-full rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white py-2.5 text-sm font-semibold transition"
            >
              Unlock Profile
            </button>
          </form>

          {state.profiles.length > 1 && (
            <div className="pt-3 border-t border-[#EFE8DC] space-y-2">
              <div className="text-[11px] font-medium text-[#7D756A]">
                Or switch to another local profile:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {state.profiles
                  .filter((p) => p.id !== state.activeProfile.id)
                  .map((p) => (
                    <button
                      key={p.id}
                      onClick={async () => {
                        setUnlockErr(null);
                        setUnlockPass('');
                        setState(await api.switchProfile(p.id));
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#F5EFE6] hover:bg-[#EAE2D6] px-3 py-1 text-xs font-medium text-[#24211D]"
                    >
                      {p.hasPassword && <Lock className="w-3 h-3" />}
                      {p.name}
                    </button>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const connectedAppsCount = state.connectors.filter((c) => c.connected).length;
  const scheduledCount = state.tasks.filter((t) => t.enabled).length;

  const navItems: Array<{
    key: TabKey;
    label: string;
    icon: React.ReactNode;
    badge?: string | number;
  }> = [
    {
      key: 'chat',
      label: 'Command Studio',
      icon: <MessageSquareHeart className="w-4 h-4" />,
    },
    {
      key: 'apps',
      label: 'Connectors',
      icon: <Plug className="w-4 h-4" />,
      badge: `${connectedAppsCount} on`,
    },
    {
      key: 'scheduler',
      label: 'Scheduler',
      icon: <CalendarClock className="w-4 h-4" />,
      badge: scheduledCount || undefined,
    },
    {
      key: 'files',
      label: 'Documents',
      icon: <FileText className="w-4 h-4" />,
      badge: state.artifacts.length || undefined,
    },
    {
      key: 'memory',
      label: 'Memory',
      icon: <Brain className="w-4 h-4" />,
      badge: state.memories.length || undefined,
    },
    {
      key: 'agents',
      label: 'Skills',
      icon: <Sparkles className="w-4 h-4" />,
      badge: state.agents.length,
    },
    {
      key: 'vault',
      label: 'LLM Vault',
      icon: <KeyRound className="w-4 h-4" />,
    },
  ];

  return (
    <div className="h-screen overflow-hidden muse-paper-bg flex flex-col md:flex-row">
      {/* Sidebar (independent scroll, hidden scrollbar) */}
      <aside className="w-full md:w-72 md:h-full md:overflow-y-auto no-scrollbar shrink-0 border-b md:border-b-0 md:border-r border-[#E7DFD3] bg-[#F6F0E6]/90 backdrop-blur px-4 py-5 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          {/* Brand Header */}
          <div className="flex items-center justify-between px-2">
            <div className="flex items-center gap-3">
              <JerryLogo size={42} />
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-display text-xl font-bold tracking-tight text-[#24211D]">
                    Jerry
                  </span>
                  <span className="rounded-full bg-[#CBE7D3] text-[#2F6340] px-2 py-0.5 text-[10px] font-semibold">
                    {window.jerryDesktop?.isDesktop ? 'Desktop' : 'OSS'}
                  </span>
                </div>
                <p className="text-[11px] text-[#7D756A]">
                  Your AI Agent
                </p>
              </div>
            </div>
          </div>

