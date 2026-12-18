import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Mail,
  NotebookPen,
  Pause,
  Play,
  Plus,
  Trash2,
  Zap,
} from 'lucide-react';
import type { JerryBootstrapState, TaskCategory } from '../../shared/types';
import { api } from '../api';

interface SchedulerViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
}

const CATEGORY_META: Record<
  TaskCategory,
  { label: string; bg: string; icon: React.ReactNode }
> = {
  email: {
    label: 'Gmail Email',
    bg: 'bg-[#FDECE8] text-[#9E3D26]',
    icon: <Mail className="w-3.5 h-3.5" />,
  },
  calendar: {
    label: 'Google Calendar',
    bg: 'bg-[#FDF4E2] text-[#8E6518]',
    icon: <CalendarClock className="w-3.5 h-3.5" />,
  },
  document: {
    label: 'Google Doc (.docx)',
    bg: 'bg-[#E9F2FC] text-[#2B5D94]',
    icon: <FileText className="w-3.5 h-3.5" />,
  },
  spreadsheet: {
    label: 'Google Sheet (.xlsx)',
    bg: 'bg-[#EEF7F0] text-[#3E7A52]',
    icon: <FileSpreadsheet className="w-3.5 h-3.5" />,
  },
  notion: {
    label: 'Notion Sync',
    bg: 'bg-[#EFEAFB] text-[#5C49A3]',
    icon: <NotebookPen className="w-3.5 h-3.5" />,
  },
  workflow: {
    label: 'Custom Workflow',
    bg: 'bg-[#F5EFE6] text-[#5A544D]',
    icon: <Zap className="w-3.5 h-3.5" />,
  },
};

function defaultLocalDatetime(): string {
  const dt = new Date(Date.now() + 2 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours(),
  )}:${pad(dt.getMinutes())}`;
}

export const SchedulerView: React.FC<SchedulerViewProps> = ({
  state,
  onStateChange,
}) => {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<TaskCategory>('email');
  const [catOpen, setCatOpen] = useState(false);
  const [scheduleType, setScheduleType] = useState<'once' | 'cron' | 'interval'>(
    'cron',
  );
  const [cronExpression, setCronExpression] = useState('0 9 * * 1');
  const [intervalMinutes, setIntervalMinutes] = useState(15);
  const [runAtLocal, setRunAtLocal] = useState(defaultLocalDatetime);
  const [recipientOrChannel, setRecipientOrChannel] = useState('');
  const [promptOrPayload, setPromptOrPayload] = useState('');
  const [runningId, setRunningId] = useState<string | null>(null);
  const catMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (catMenuRef.current && !catMenuRef.current.contains(e.target as Node)) {
        setCatOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !promptOrPayload.trim()) return;
    const res = await api.createTask({
      title: title.trim(),
      category,
      scheduleType,
      cronExpression: scheduleType === 'cron' ? cronExpression : undefined,
      intervalMinutes: scheduleType === 'interval' ? intervalMinutes : undefined,
      runAt:
        scheduleType === 'once' ? new Date(runAtLocal).toISOString() : undefined,
      recipientOrChannel: recipientOrChannel.trim() || undefined,
      promptOrPayload: promptOrPayload.trim(),
    });
    onStateChange(res.state);
    setTitle('');
    setRecipientOrChannel('');
    setPromptOrPayload('');
  };

  const handleRunNow = async (id: string) => {
    setRunningId(id);
    try {
      const res = await api.runTaskNow(id);
      onStateChange(res.state);
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#24211D]">
          Automations & Background Scheduler
        </h1>
        <p className="text-sm text-[#6B655D]">
          Runs continuously in the background (cron, intervals, or one-time). Ready-text drafts execute with 0 LLM tokens!
        </p>
      </div>

      {/* Create Schedule Form */}
      <form onSubmit={handleCreate} className="muse-card rounded-3xl p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
          <CalendarClock className="w-4 h-4 text-[#E98365]" />
          New Scheduled Action
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Task title (e.g. Friday Investor Update)"
            className="md:col-span-2 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          />

          {/* Custom Icon Category Dropdown */}
          <div ref={catMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setCatOpen((v) => !v)}
              className="w-full flex items-center justify-between rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm text-[#24211D]"
            >
              <span className="flex items-center gap-2 truncate">
                {CATEGORY_META[category].icon}
                <span>{CATEGORY_META[category].label}</span>
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[#7D756A] shrink-0" />
            </button>
            {catOpen && (
              <div className="absolute left-0 right-0 mt-1 rounded-2xl bg-white border border-[#E7DFD3] shadow-lg p-1.5 z-20 space-y-0.5">
                {(Object.keys(CATEGORY_META) as TaskCategory[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setCategory(key);
                      setCatOpen(false);
                    }}
                    className="w-full flex items-center justify-between rounded-xl px-2.5 py-2 text-xs hover:bg-[#FAF7F2]"
                  >
                    <span className="flex items-center gap-2 text-[#24211D]">
                      {CATEGORY_META[key].icon}
                      {CATEGORY_META[key].label}
                    </span>
                    {category === key && <Check className="w-3.5 h-3.5 text-[#3E7A52]" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          <input
            type="text"
            value={recipientOrChannel}
            onChange={(e) => setRecipientOrChannel(e.target.value)}
            placeholder="To / Workspace (e.g. team@co.io)"
            className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <select
            value={scheduleType}
            onChange={(e) =>
              setScheduleType(e.target.value as 'once' | 'cron' | 'interval')
            }
            className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          >
            <option value="cron">Recurring (Cron)</option>
            <option value="interval">Every N Minutes</option>
            <option value="once">One-Time Date & Time</option>
          </select>

          {scheduleType === 'cron' && (
            <div className="flex gap-1.5">
              <input
                type="text"
                value={cronExpression}
                onChange={(e) => setCronExpression(e.target.value)}
                placeholder="0 9 * * 1"
                className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm font-code focus:outline-none"
              />
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) setCronExpression(e.target.value);
                }}
                className="rounded-2xl bg-[#F5EFE6] border border-[#E2D9CB] px-2 text-xs text-[#5A544D]"
                title="Cron presets"
              >
                <option value="">Preset</option>
                <option value="* * * * *">Every min</option>
                <option value="0 9 * * *">Daily 9am</option>
                <option value="0 9 * * 1">Mon 9am</option>
              </select>
            </div>
          )}

          {scheduleType === 'interval' && (
            <div className="flex items-center gap-2 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2">
              <span className="text-xs text-[#6B655D]">Every</span>
              <input
                type="number"
                min={1}
                max={1440}
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value) || 1)}
                className="w-16 bg-transparent text-sm font-code focus:outline-none"
              />
              <span className="text-xs text-[#6B655D]">min</span>
            </div>
          )}

          {scheduleType === 'once' && (
            <input
              type="datetime-local"
              value={runAtLocal}
              onChange={(e) => setRunAtLocal(e.target.value)}
              className="rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3 py-2 text-xs font-code focus:outline-none"
            />
          )}

          <input
            type="text"
            value={promptOrPayload}
            onChange={(e) => setPromptOrPayload(e.target.value)}
            placeholder="Message body or AI prompt to run at schedule time…"
            className="md:col-span-2 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-sm focus:outline-none"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!title.trim() || !promptOrPayload.trim()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#24211D] hover:bg-[#3A352F] disabled:opacity-40 text-white px-5 py-2 text-sm font-medium transition"
          >
            <Plus className="w-4 h-4" />
            Schedule Task
          </button>
        </div>
      </form>

      {/* Scheduled List */}
      <div className="space-y-3">
        {state.tasks.map((task) => {
          const badge = CATEGORY_META[task.category];
          return (
            <div
              key={task.id}
              className="muse-card rounded-3xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.bg}`}
                  >
                    {badge.icon}
                    {badge.label}
                  </span>
                  <h3 className="font-semibold text-[#24211D]">{task.title}</h3>
                  {task.recipientOrChannel && (
                    <span className="text-xs text-[#7D756A]">
                      → {task.recipientOrChannel}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#5A544D]">{task.promptOrPayload}</p>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#7D756A]">
                  <span className="font-code">
                    {task.scheduleType === 'cron'
                      ? `cron: ${task.cronExpression}`
                      : task.scheduleType === 'interval'
                        ? `every ${task.intervalMinutes} min`
                        : task.runAt
                          ? `at: ${new Date(task.runAt).toLocaleString()}`
                          : 'one-time'}
                  </span>
                  <span>• status: {task.status}</span>
                  <span>• runs: {task.runCount}</span>
                </div>
                {task.lastResult && (
                  <div className="mt-1 rounded-xl bg-[#FAF7F2] border border-[#EAE2D6] px-3 py-1.5 text-xs text-[#3E7A52]">
                    Last output: {task.lastResult}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => handleRunNow(task.id)}
                  disabled={runningId === task.id}
                  className="inline-flex items-center gap-1 rounded-full bg-[#EEF7F0] hover:bg-[#CBE7D3] text-[#2F6340] px-3.5 py-1.5 text-xs font-semibold transition"
                >
                  <Zap className="w-3.5 h-3.5" />
                  {runningId === task.id ? 'Running…' : 'Run Now'}
                </button>
                <button
                  onClick={async () =>
                    onStateChange((await api.toggleTask(task.id)).state)
                  }
                  className="p-2 rounded-full bg-[#F5EFE6] hover:bg-[#EAE2D6] text-[#5A544D] transition"
                  title={task.enabled ? 'Pause' : 'Resume'}
                >
                  {task.enabled ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={async () => onStateChange(await api.deleteTask(task.id))}
                  className="p-2 rounded-full text-[#8B8175] hover:text-[#B94A32] hover:bg-[#FDECE8] transition"
                  title="Delete task"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
