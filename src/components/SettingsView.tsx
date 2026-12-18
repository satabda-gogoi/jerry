import React, { useState } from 'react';
import {
  CheckCircle2,
  Leaf,
  Lock,
  Monitor,
  Moon,
  Plus,
  Shield,
  Sun,
  Trash2,
  Unlock,
  User,
} from 'lucide-react';
import type { JerryBootstrapState } from '../../shared/types';
import { api } from '../api';
import type { ThemeMode } from '../theme';

interface SettingsViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
  theme: ThemeMode;
  onThemeChange: (next: ThemeMode) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  state,
  onStateChange,
  theme,
  onThemeChange,
}) => {
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfilePass, setNewProfilePass] = useState('');
  const [editName, setEditName] = useState(state.activeProfile.name);
  const [editPass, setEditPass] = useState('');
  const [switchTargetId, setSwitchTargetId] = useState<string | null>(null);
  const [switchPass, setSwitchPass] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const ts = state.tokenSettings;
  const totalUsed =
    state.tokenStats.totalPromptTokens + state.tokenStats.totalCompletionTokens;

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProfileName.trim()) return;
    setStatusMsg(null);
    const next = await api.createProfile({
      name: newProfileName.trim(),
      password: newProfilePass.trim() || undefined,
    });
    onStateChange(next);
    setEditName(next.activeProfile.name);
    setNewProfileName('');
    setNewProfilePass('');
    setStatusMsg('Created and switched to new profile.');
  };

  const handleUpdateCurrent = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    const next = await api.updateProfile({
      name: editName.trim() || undefined,
      password: editPass.trim() || undefined,
    });
    onStateChange(next);
    setEditPass('');
    setStatusMsg('Profile settings saved.');
  };

  const handleSwitch = async (profileId: string, hasPass: boolean) => {
    setStatusMsg(null);
    if (hasPass && switchTargetId !== profileId) {
      setSwitchTargetId(profileId);
      setSwitchPass('');
      return;
    }
    try {
      const next = await api.switchProfile(profileId, switchPass || undefined);
      onStateChange(next);
      setEditName(next.activeProfile.name);
      setSwitchTargetId(null);
      setSwitchPass('');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Incorrect password');
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#24211D]">
          Settings & Profiles
        </h1>
        <p className="text-sm text-[#6B655D]">
          Manage Token Saver optimization rules and separate local workspace profiles with optional password protection.
        </p>
      </div>

      {statusMsg && (
        <div className="rounded-2xl bg-[#F5EFE6] border border-[#E7DFD3] px-4 py-2.5 text-xs text-[#24211D]">
          {statusMsg}
        </div>
      )}

      {/* Appearance / Theme Mode */}
      <div className="muse-card rounded-3xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#24211D]">
              Appearance
            </h2>
            <p className="text-xs text-[#6B655D]">
              Choose Light, Dark, or follow your Windows System Default automatically.
            </p>
          </div>
          <div className="inline-flex rounded-full bg-[#F5EFE6] border border-[#E7DFD3] p-1 gap-1">
            {(
              [
                { id: 'system', label: 'System Default', icon: Monitor },
                { id: 'light', label: 'Light', icon: Sun },
                { id: 'dark', label: 'Dark', icon: Moon },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const selected = theme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onThemeChange(opt.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    selected
                      ? 'bg-[#24211D] text-white shadow-sm'
                      : 'text-[#5A544D] hover:bg-white/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Token Saver Section */}
      <div className="muse-card rounded-3xl p-5 space-y-4 bg-gradient-to-br from-[#FFFFFF] to-[#EEF7F0]/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
            <Leaf className="w-4 h-4 text-[#4B8B61]" />
            Token-Saver Engine (First Priority)
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="font-semibold text-[#3E7A52]">
              Saved: {state.tokenStats.totalTokensSaved.toLocaleString()} tok
            </span>
            <span className="text-[#6B655D]">
              Used: {totalUsed.toLocaleString()} tok
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs">
          <div className="rounded-2xl bg-white border border-[#E7DFD3] px-3.5 py-2.5">
            <div className="text-[#7D756A]">Cache hits</div>
            <div className="text-base font-bold text-[#24211D]">
              {state.tokenStats.cacheHits}
            </div>
          </div>
          <div className="rounded-2xl bg-white border border-[#E7DFD3] px-3.5 py-2.5">
            <div className="text-[#7D756A]">0-token runs</div>
            <div className="text-base font-bold text-[#24211D]">
              {state.tokenStats.deterministicRuns}
            </div>
          </div>
          <div className="rounded-2xl bg-white border border-[#E7DFD3] px-3.5 py-2.5">
            <div className="text-[#7D756A]">Schemas pruned</div>
            <div className="text-base font-bold text-[#24211D]">
              {state.tokenStats.savedByToolPruning.toLocaleString()}
            </div>
          </div>
          <div className="rounded-2xl bg-white border border-[#E7DFD3] px-3.5 py-2.5">
            <div className="text-[#7D756A]">Compacted</div>
            <div className="text-base font-bold text-[#24211D]">
              {state.tokenStats.savedByCompaction.toLocaleString()}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          {[
            {
              key: 'semanticCache' as const,
              title: 'Prompt Cache',
              desc: 'Instant 0-token replies for repeat queries',
            },
            {
              key: 'lazyToolPruning' as const,
              title: 'Lazy MCP Pruning',
              desc: 'Only send relevant tool schemas',
            },
            {
              key: 'smartTierRouting' as const,
              title: 'Lite Tier Routing',
              desc: 'Auto-pick Flash-Lite / local models',
            },
            {
              key: 'historyCompaction' as const,
              title: 'History Compaction',
              desc: 'Trim older turns to compact context',
            },
            {
              key: 'memoryRecall' as const,
              title: 'Selective Memory',
              desc: 'Inject only matching long-term memories',
            },
          ].map((item) => (
            <label
              key={item.key}
              className="flex items-start gap-2.5 rounded-2xl bg-white border border-[#E2D9CB] p-3 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={ts[item.key]}
                onChange={async (e) =>
                  onStateChange(
                    await api.updateTokenSettings({ [item.key]: e.target.checked }),
                  )
                }
                className="mt-0.5 accent-[#24211D]"
              />
              <div>
                <div className="font-semibold text-[#24211D]">{item.title}</div>
                <div className="text-[11px] text-[#6B655D]">{item.desc}</div>
              </div>
            </label>
          ))}
        </div>
      </div>

      {/* Current Profile Settings */}
      <form onSubmit={handleUpdateCurrent} className="muse-card rounded-3xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
            <Shield className="w-4 h-4 text-[#E98365]" />
            Active Profile Settings ({state.activeProfile.name})
          </div>
          {state.activeProfile.hasPassword && (
            <button
              type="button"
              onClick={async () => onStateChange(await api.lockProfile())}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#F5EFE6] hover:bg-[#EAE2D6] px-3.5 py-1.5 text-xs font-semibold text-[#24211D]"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock Profile Now
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="text"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder="Profile display name"
            className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          />
          <input
            type="password"
            value={editPass}
            onChange={(e) => setEditPass(e.target.value)}
            placeholder={
              state.activeProfile.hasPassword
                ? 'New password (leave blank to keep)'
                : 'Optional password to lock profile'
            }
            className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white px-5 py-2.5 text-xs font-semibold transition"
            >
              Save Profile
            </button>
            {state.activeProfile.hasPassword && (
              <button
                type="button"
                onClick={async () =>
                  onStateChange(await api.updateProfile({ removePassword: true }))
                }
                className="inline-flex items-center gap-1 rounded-full bg-[#FDECE8] text-[#9E3D26] px-3.5 py-2.5 text-xs font-semibold"
              >
                <Unlock className="w-3.5 h-3.5" />
                Remove Lock
              </button>
            )}
          </div>
        </div>
      </form>

      {/* Switch or Create Profiles */}
      <div className="muse-card rounded-3xl p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
          <User className="w-4 h-4 text-[#5F9E75]" />
          Local Workspace Profiles
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {state.profiles.map((p) => {
            const isCurrent = p.id === state.activeProfile.id;
            return (
              <div
                key={p.id}
                className={`rounded-2xl border p-3.5 space-y-2 ${
                  isCurrent
                    ? 'bg-[#FFFDF9] border-[#24211D]'
                    : 'bg-[#FAF7F2] border-[#E7DFD3]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-[#24211D] border border-[#E2D9CB]"
                      style={{ backgroundColor: p.avatarColor }}
                    >
                      {p.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 text-sm font-semibold text-[#24211D]">
                        {p.name}
                        {p.hasPassword && (
                          <Lock className="w-3 h-3 text-[#7D756A]" />
                        )}
                      </div>
                      <div className="text-[11px] text-[#7D756A]">
                        {p.hasPassword ? 'Password protected' : 'Open local profile'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isCurrent ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF7F0] text-[#3E7A52] px-2.5 py-1 text-[11px] font-semibold">
                        <CheckCircle2 className="w-3 h-3" />
                        Active
                      </span>
                    ) : (
                      <button
                        onClick={() => handleSwitch(p.id, p.hasPassword)}
                        className="rounded-full bg-[#24211D] text-white px-3.5 py-1 text-xs font-semibold hover:bg-[#3A352F]"
                      >
                        Switch
                      </button>
                    )}
                    {state.profiles.length > 1 && (
                      <button
                        onClick={async () =>
                          onStateChange(await api.deleteProfile(p.id))
                        }
                        className="p-1.5 rounded-full text-[#8B8175] hover:text-[#B94A32] hover:bg-[#FDECE8]"
                        title="Delete profile"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {switchTargetId === p.id && (
                  <div className="flex gap-2 pt-1">
                    <input
                      type="password"
                      value={switchPass}
                      onChange={(e) => setSwitchPass(e.target.value)}
                      placeholder="Enter profile password…"
                      className="flex-1 rounded-xl bg-white border border-[#E2D9CB] px-3 py-1.5 text-xs focus:outline-none"
                    />
                    <button
                      onClick={() => handleSwitch(p.id, true)}
                      className="rounded-full bg-[#24211D] text-white px-3 py-1 text-xs font-semibold"
                    >
                      Unlock
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Create New Profile */}
        <form
          onSubmit={handleCreateProfile}
          className="pt-3 border-t border-[#EFE8DC] grid grid-cols-1 md:grid-cols-12 gap-2.5"
        >
          <input
            type="text"
            value={newProfileName}
            onChange={(e) => setNewProfileName(e.target.value)}
            placeholder="New profile name (e.g. Work or Personal)"
            className="md:col-span-5 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2 text-xs focus:outline-none"
          />
          <input
            type="password"
            value={newProfilePass}
            onChange={(e) => setNewProfilePass(e.target.value)}
            placeholder="Optional password"
            className="md:col-span-5 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2 text-xs focus:outline-none"
          />
          <button
            type="submit"
            disabled={!newProfileName.trim()}
            className="md:col-span-2 inline-flex items-center justify-center gap-1 rounded-2xl bg-[#24211D] hover:bg-[#3A352F] disabled:opacity-40 text-white px-4 py-2 text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Profile
          </button>
        </form>
      </div>
    </div>
  );
};
