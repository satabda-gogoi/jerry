import React, { useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { JerryBootstrapState, LlmProviderConfig } from '../../shared/types';
import { api } from '../api';

interface LlmVaultViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
}

export const LlmVaultView: React.FC<LlmVaultViewProps> = ({
  state,
  onStateChange,
}) => {
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [detectStatus, setDetectStatus] = useState<string | null>(null);
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('http://localhost:8000/v1');
  const [customModel, setCustomModel] = useState('meta-llama/Llama-3.1-8B-Instruct');
  const [customKey, setCustomKey] = useState('');

  const handleSaveKey = async (provider: LlmProviderConfig) => {
    const val = (keyDrafts[provider.id] || '').trim();
    if (!val) return;
    const next = await api.updateProvider(provider.id, { apiKey: val, enabled: true });
    onStateChange(next);
    setKeyDrafts((prev) => ({ ...prev, [provider.id]: '' }));
  };

  const handleDetectOllama = async () => {
    setDetectStatus('Checking local Ollama server…');
    const res = await api.detectOllama();
    onStateChange(res.state);
    setDetectStatus(
      res.ok
        ? `Connected! Imported ${res.count} local open-source model(s).`
        : res.error || 'Could not detect Ollama.',
    );
  };

  const handleAddCustomLlm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim() || !customUrl.trim() || !customModel.trim()) return;
    const next = await api.addCustomProvider({
      name: customName.trim(),
      baseUrl: customUrl.trim(),
      modelId: customModel.trim(),
      apiKey: customKey.trim() || undefined,
      isOpenSource: true,
    });
    onStateChange(next);
    setCustomName('');
    setCustomKey('');
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#24211D]">
          LLM Vault
        </h1>
        <p className="text-sm text-[#6B655D]">
          Store API keys locally, connect open-source models (Ollama, LM Studio, vLLM), or add and edit custom OpenAI-compatible endpoints.
        </p>
      </div>

      {/* Providers Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {state.providers.map((p) => (
          <div key={p.id} className="muse-card rounded-3xl p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold text-[#24211D]">{p.name}</h3>
                  {p.isOpenSource && (
                    <span className="rounded-full bg-[#EEF7F0] text-[#3E7A52] px-2 py-0.5 text-[10px] font-semibold">
                      Open Source
                    </span>
                  )}
                  {p.isDefault && (
                    <span className="rounded-full bg-[#FBE3B5] text-[#7D5A18] px-2 py-0.5 text-[10px] font-semibold">
                      Default
                    </span>
                  )}
                </div>
                {p.notes && <p className="text-xs text-[#6B655D] mt-0.5">{p.notes}</p>}
              </div>

              <button
                onClick={async () =>
                  onStateChange(await api.updateProvider(p.id, { setDefault: true }))
                }
                className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                  p.isDefault
                    ? 'bg-[#24211D] text-white'
                    : 'bg-[#F5EFE6] hover:bg-[#EAE2D6] text-[#5A544D]'
                }`}
              >
                {p.isDefault ? 'Active Default' : 'Set Default'}
              </button>
            </div>

            {/* Model selector */}
            <div className="flex items-center gap-2">
              <Cpu className="w-3.5 h-3.5 text-[#7D756A] shrink-0" />
              <select
                value={p.selectedModel}
                onChange={async (e) =>
                  onStateChange(
                    await api.updateProvider(p.id, { selectedModel: e.target.value }),
                  )
                }
                className="flex-1 rounded-xl bg-[#FAF7F2] border border-[#E2D9CB] px-3 py-1.5 text-xs focus:outline-none"
              >
                {p.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} (${m.costPer1MTokensUsd}/1M)
                  </option>
                ))}
              </select>
            </div>

            {/* Editable Base URL for local/custom endpoints */}
            {(p.isLocal || p.kind === 'custom') && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={urlDrafts[p.id] ?? p.baseUrl ?? ''}
                    onChange={(e) =>
                      setUrlDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                    }
                    onBlur={async (e) =>
                      onStateChange(
                        await api.updateProvider(p.id, { baseUrl: e.target.value }),
                      )
                    }
                    className="flex-1 rounded-xl bg-[#FAF7F2] border border-[#E2D9CB] px-3 py-1.5 text-xs font-code focus:outline-none"
                  />
                  {p.id === 'ollama' && (
                    <button
                      onClick={handleDetectOllama}
                      className="inline-flex items-center gap-1 rounded-full bg-[#24211D] text-white px-3 py-1.5 text-xs font-medium hover:bg-[#3A352F]"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Detect
                    </button>
                  )}
                </div>
                {p.id === 'ollama' && detectStatus && (
                  <div className="text-[11px] text-[#5A544D]">{detectStatus}</div>
                )}
              </div>
            )}

            {/* API Key Vault */}
            {!p.isLocal && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-3.5 h-3.5 text-[#7D756A] shrink-0" />
                  <input
                    type="password"
                    value={keyDrafts[p.id] || ''}
                    onChange={(e) =>
                      setKeyDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                    }
                    placeholder={
                      p.hasApiKey
                        ? `Stored locally: ${p.apiKeyMasked}`
                        : 'Paste API key to store locally…'
                    }
                    className="flex-1 rounded-xl bg-[#FAF7F2] border border-[#E2D9CB] px-3 py-1.5 text-xs font-code focus:outline-none"
                  />
                  <button
                    onClick={() => handleSaveKey(p)}
                    className="rounded-full bg-[#24211D] text-white px-3 py-1.5 text-xs font-medium hover:bg-[#3A352F]"
                  >
                    Save
                  </button>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#7D756A]">
                  <span className="inline-flex items-center gap-1">
                    {p.hasApiKey ? (
                      <>
                        <CheckCircle2 className="w-3 h-3 text-[#4B8B61]" />
                        Key stored locally
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-3 h-3" />
                        No key stored
                      </>
                    )}
                  </span>
                  {p.hasApiKey && (
                    <button
                      onClick={async () =>
                        onStateChange(
                          await api.updateProvider(p.id, { clearKey: true }),
                        )
                      }
                      className="text-[#9E3D26] hover:underline"
                    >
                      Remove key
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Add Custom Open-Source Endpoint */}
      <form onSubmit={handleAddCustomLlm} className="muse-card rounded-3xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#24211D]">
          <Plus className="w-4 h-4 text-[#E98365]" />
          Add Custom Open-Source / OpenAI-Compatible Endpoint (vLLM, Together, LocalAI)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="Provider Name"
            className="md:col-span-3 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2 text-xs focus:outline-none"
          />
          <input
            type="text"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="Base URL (http://localhost:8000/v1)"
            className="md:col-span-3 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2 text-xs font-code focus:outline-none"
          />
          <input
            type="text"
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            placeholder="Model ID"
            className="md:col-span-2 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2 text-xs font-code focus:outline-none"
          />
          <input
            type="password"
            value={customKey}
            onChange={(e) => setCustomKey(e.target.value)}
            placeholder="Optional API Key"
            className="md:col-span-2 rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2 text-xs font-code focus:outline-none"
          />
          <button
            type="submit"
            className="md:col-span-2 rounded-2xl bg-[#24211D] hover:bg-[#3A352F] text-white px-4 py-2 text-xs font-semibold transition"
          >
            Add LLM
          </button>
        </div>
      </form>
    </div>
  );
};
