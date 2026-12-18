import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Compass,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Globe,
  HardDrive,
  KeyRound,
  Mail,
  NotebookPen,
  Plug,
  Plus,
  Search,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { JerryBootstrapState, McpAppConnector } from '../../shared/types';
import { api } from '../api';

interface McpAppsViewProps {
  state: JerryBootstrapState;
  onStateChange: (next: JerryBootstrapState) => void;
}

function renderConnectorIcon(iconName: string) {
  const cls = 'w-5 h-5 text-[#24211D]';
  switch (iconName) {
    case 'Mail':
      return <Mail className={cls} />;
    case 'CalendarClock':
      return <CalendarClock className={cls} />;
    case 'HardDrive':
      return <HardDrive className={cls} />;
    case 'FileText':
      return <FileText className={cls} />;
    case 'FileSpreadsheet':
      return <FileSpreadsheet className={cls} />;
    case 'NotebookPen':
      return <NotebookPen className={cls} />;
    case 'Globe':
      return <Globe className={cls} />;
    case 'Search':
      return <Search className={cls} />;
    case 'Compass':
      return <Compass className={cls} />;
    default:
      return <Plug className={cls} />;
  }
}

function parseHeadersInput(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k.trim() && v !== undefined) out[k.trim()] = String(v);
    }
    return out;
  }
  const out: Record<string, string> = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}

export const McpAppsView: React.FC<McpAppsViewProps> = ({ state, onStateChange }) => {
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<{
    name: string;
    url: string;
  } | null>(null);
  const [googleModalConnector, setGoogleModalConnector] =
    useState<McpAppConnector | null>(null);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [savingGoogle, setSavingGoogle] = useState(false);

  // OAuth Setup / Token fallback modal (for GitHub, Slack, or servers without anonymous DCR)
  const [oauthSetupModal, setOauthSetupModal] = useState<{
    connector: McpAppConnector;
    redirectUri: string;
    authorizationEndpoint?: string;
  } | null>(null);
  const [setupMode, setSetupMode] = useState<'oauth' | 'token'>('token');
  const [setupClientId, setSetupClientId] = useState('');
  const [setupClientSecret, setSetupClientSecret] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [savingSetup, setSavingSetup] = useState(false);

  // Custom MCP modal state
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customAuthType, setCustomAuthType] = useState<
    'oauth' | 'bearer' | 'headers' | 'none'
  >('oauth');
  const [customBearer, setCustomBearer] = useState('');
  const [customHeadersText, setCustomHeadersText] = useState('');
  const [addingCustom, setAddingCustom] = useState(false);

  useEffect(() => {
    const refreshFromOAuth = async (msg?: string) => {
      const fresh = await api.bootstrap();
      onStateChange(fresh);
      setPendingAuthUrl(null);
      setFeedback(msg || 'Authorization updated!');
    };
    const onMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'jerry-oauth-complete') {
        void refreshFromOAuth(ev.data.message);
      }
    };
    window.addEventListener('message', onMessage);
    const unsubDesktop = window.jerryDesktop?.onOAuthComplete((payload) => {
      void refreshFromOAuth(payload.message);
    });
    return () => {
      window.removeEventListener('message', onMessage);
      unsubDesktop?.();
    };
  }, [onStateChange]);

  const launchExternalOAuth = async (name: string, authUrl: string) => {
    setPendingAuthUrl({ name, url: authUrl });
    if (window.jerryDesktop?.openOAuth) {
      await window.jerryDesktop.openOAuth(authUrl);
      setFeedback(
        `Opened ${name} setup window. Sign in and allow access to complete connection.`,
      );
    } else {
      const popup = window.open(
        authUrl,
        'jerry-oauth',
        'width=600,height=760,noopener=no',
      );
      if (!popup) {
        setFeedback(
          `Popup blocked by browser. Click "Open ${name} Setup Page" below to authorize.`,
        );
      } else {
        setFeedback(
          `Opened ${name} setup page. Sign in and click Allow to complete connection.`,
        );
      }
    }
  };

  const handleToggle = async (conn: McpAppConnector) => {
    setTogglingId(conn.id);
    setFeedback(null);
    setPendingAuthUrl(null);
    try {
      const res = await api.toggleConnector(conn.id);
      onStateChange(res.state);

      if (res.action === 'open_oauth' && res.authUrl) {
        await launchExternalOAuth(conn.name, res.authUrl);
      } else if (res.action === 'needs_google_client') {
        setGoogleModalConnector(conn);
      } else if (res.action === 'needs_oauth_setup') {
        setOauthSetupModal({
          connector: res.connector,
          redirectUri: res.redirectUri || state.oauthCallbackUrl,
          authorizationEndpoint: res.authorizationEndpoint,
        });
      } else if (res.connector.lastError) {
        setFeedback(`${conn.name}: ${res.connector.lastError}`);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Connection failed');
    } finally {
      setTogglingId(null);
    }
  };

  const handleAddCustomMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customUrl.trim() || addingCustom) return;
    setAddingCustom(true);
    setFeedback(null);
    setPendingAuthUrl(null);
    try {
      const parsedHeaders =
        customAuthType === 'headers' ? parseHeadersInput(customHeadersText) : undefined;
      const res = await api.addCustomConnector({
        name: customName.trim() || undefined,
        linkOrCommand: customUrl.trim(),
        authType: customAuthType,
        bearerToken: customAuthType === 'bearer' ? customBearer.trim() : undefined,
        customHeaders: parsedHeaders,
      });
      onStateChange(res.state);
      setCustomModalOpen(false);
      setCustomName('');
      setCustomUrl('');
      setCustomBearer('');
      setCustomHeadersText('');

      if (res.action === 'open_oauth' && res.authUrl) {
        await launchExternalOAuth(res.connector.name, res.authUrl);
      } else if (res.action === 'needs_oauth_setup') {
        setOauthSetupModal({
          connector: res.connector,
          redirectUri: res.redirectUri || state.oauthCallbackUrl,
          authorizationEndpoint: res.authorizationEndpoint,
        });
      } else if (res.connector.connected) {
        setFeedback(
          `Connected "${res.connector.name}" (${res.connector.tools.length} tool(s) discovered).`,
        );
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to connect custom MCP');
    } finally {
      setAddingCustom(false);
    }
  };

  const handleSaveOAuthSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oauthSetupModal || savingSetup) return;
    setSavingSetup(true);
    setFeedback(null);
    try {
      const res = await api.saveConnectorAuth(
        oauthSetupModal.connector.id,
        setupMode === 'token'
          ? { bearerToken: setupToken.trim() }
          : {
              oauthClientId: setupClientId.trim(),
              oauthClientSecret: setupClientSecret.trim() || undefined,
            },
      );
      onStateChange(res.state);
      setOauthSetupModal(null);
      setSetupClientId('');
      setSetupClientSecret('');
      setSetupToken('');

      if (res.action === 'open_oauth' && res.authUrl) {
        await launchExternalOAuth(res.connector.name, res.authUrl);
      } else if (res.connector.connected) {
        setFeedback(
          `Connected "${res.connector.name}" (${res.connector.tools.length} tools).`,
        );
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Authorization failed');
    } finally {
      setSavingSetup(false);
    }
  };

  const handleSaveGoogleClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!googleClientId.trim() || !googleModalConnector) return;
    setSavingGoogle(true);
    try {
      const next = await api.saveGoogleOAuthClient({
        clientId: googleClientId.trim(),
        clientSecret: googleClientSecret.trim() || undefined,
      });
      onStateChange(next);
      const target = googleModalConnector;
      setGoogleModalConnector(null);
      await handleToggle(target);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to save Google Client ID');
    } finally {
      setSavingGoogle(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-2xl font-semibold text-[#24211D]">
            Connectors
          </h1>
          <p className="text-sm text-[#6B655D]">
            Connect Google Workspace, Notion, Web Search, or add any custom MCP server with OAuth setup or authentication keys.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCustomModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white px-4 py-2 text-xs font-semibold transition shrink-0 mt-1"
        >
          <Plus className="w-3.5 h-3.5" />
          Custom MCP
        </button>
      </div>

      {feedback && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#5A544D] bg-[#F5EFE6] border border-[#E7DFD3] rounded-2xl px-4 py-3">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-[#E98365] shrink-0" />
            {feedback}
          </span>
          {pendingAuthUrl && (
            <a
              href={pendingAuthUrl.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full bg-[#24211D] text-white px-3.5 py-1.5 text-xs font-semibold hover:bg-[#3A352F]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open {pendingAuthUrl.name} Setup Page
            </a>
          )}
        </div>
      )}

      {/* Connectors Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {state.connectors.map((conn) => (
          <div
            key={conn.id}
            className="muse-card rounded-3xl p-5 flex flex-col justify-between gap-4 transition hover:shadow-md"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className="w-11 h-11 rounded-2xl flex items-center justify-center border border-[#E7DFD3]"
                    style={{ backgroundColor: conn.accentColor }}
                  >
                    {renderConnectorIcon(conn.icon)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-[#24211D]">{conn.name}</h3>
                      {conn.connected && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF7F0] text-[#3E7A52] px-2 py-0.5 text-[11px] font-medium">
                          <CheckCircle2 className="w-3 h-3" />
                          Connected
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#7D756A]">
                      {conn.connectionModeLabel}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {conn.isCustom && (
                    <button
                      onClick={async () =>
                        onStateChange(await api.deleteConnector(conn.id))
                      }
                      className="p-2 rounded-full text-[#8B8175] hover:text-[#B94A32] hover:bg-[#FDECE8] transition"
                      title="Remove custom connector"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    onClick={() => handleToggle(conn)}
                    disabled={togglingId === conn.id}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                      conn.connected
                        ? 'bg-[#F5EFE6] hover:bg-[#FDECE8] text-[#5A544D] hover:text-[#9E3D26] border border-[#E2D9CB]'
                        : 'bg-[#24211D] hover:bg-[#3A352F] text-white'
                    }`}
                  >
                    {togglingId === conn.id
                      ? 'Authorizing…'
                      : conn.connected
                        ? 'Disconnect'
                        : 'Connect'}
                  </button>
                </div>
              </div>

              <p className="text-xs text-[#5A544D] leading-relaxed">
                {conn.description}
              </p>

              {(conn.mcpUrl || conn.packageName) && (
                <div className="font-code text-[11px] text-[#7A7165] bg-[#FAF7F2] rounded-xl px-3 py-1.5 truncate border border-[#ECE4D7]">
                  {conn.mcpUrl || conn.packageName}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#F0EAE0]">
              {conn.tools.slice(0, 4).map((t) => (
                <span
                  key={t.name}
                  className="inline-flex items-center gap-1 rounded-full bg-[#FAF7F2] border border-[#E7DFD3] px-2.5 py-0.5 text-[11px] text-[#5A544D]"
                >
                  <Wrench className="w-2.5 h-2.5 text-[#8371C7]" />
                  {t.name}
                </span>
              ))}
              {conn.tools.length === 0 && (
                <span className="text-[11px] text-[#9A9185]">
                  Tools auto-discovered on connect
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Custom MCP Popup Modal */}
      {customModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#24211D]/40 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleAddCustomMcp}
            className="muse-card rounded-3xl p-6 max-w-lg w-full space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#24211D]">
                  Add Custom MCP Connector
                </h2>
                <p className="text-xs text-[#6B655D] mt-1">
                  Enter any Streamable HTTP / SSE MCP URL (or local stdio command) with optional OAuth redirect or auth keys.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="p-1.5 rounded-full hover:bg-[#F5EFE6]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Connector Name (optional, e.g. Linear or GitHub)"
                className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs focus:outline-none"
              />

              <input
                type="text"
                required
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="MCP URL (https://.../mcp) or command (npx -y ...)"
                className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
              />

              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-xs font-medium text-[#5A544D]">
                  <KeyRound className="w-3.5 h-3.5 text-[#E98365]" />
                  Authentication Method
                </label>
                <select
                  value={customAuthType}
                  onChange={(e) =>
                    setCustomAuthType(
                      e.target.value as 'oauth' | 'bearer' | 'headers' | 'none',
                    )
                  }
                  className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs focus:outline-none"
                >
                  <option value="oauth">OAuth 2.0 (Auto-redirect to Setup Page)</option>
                  <option value="bearer">Optional Bearer Token / API Key</option>
                  <option value="headers">Custom Auth Headers (JSON or Key: Value)</option>
                  <option value="none">None (Public / Local MCP)</option>
                </select>
              </div>

              {customAuthType === 'bearer' && (
                <input
                  type="password"
                  value={customBearer}
                  onChange={(e) => setCustomBearer(e.target.value)}
                  placeholder="Bearer token or API key"
                  className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
                />
              )}

              {customAuthType === 'headers' && (
                <textarea
                  rows={3}
                  value={customHeadersText}
                  onChange={(e) => setCustomHeadersText(e.target.value)}
                  placeholder={'x-api-key: your-key\nAuthorization: Bearer your-token'}
                  className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
                />
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="rounded-full bg-[#F5EFE6] px-4 py-2 text-xs font-semibold text-[#5A544D]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={addingCustom || !customUrl.trim()}
                className="rounded-full bg-[#24211D] hover:bg-[#3A352F] disabled:opacity-40 text-white px-5 py-2 text-xs font-semibold"
              >
                {addingCustom ? 'Connecting…' : 'Connect & Setup'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* OAuth / Token Setup Modal for Custom MCPs without anonymous DCR (GitHub, Slack, etc.) */}
      {oauthSetupModal && (
        <div className="fixed inset-0 z-50 bg-[#24211D]/40 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveOAuthSetup}
            className="muse-card rounded-3xl p-6 max-w-lg w-full space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#24211D]">
                  Authorize {oauthSetupModal.connector.name}
                </h2>
                <p className="text-xs text-[#6B655D] mt-1">
                  This server uses OAuth 2.0 without public auto-registration. Connect instantly with a Personal Access / Bearer Token, or enter an OAuth App Client ID to open its login screen.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOauthSetupModal(null)}
                className="p-1.5 rounded-full hover:bg-[#F5EFE6]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSetupMode('token')}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  setupMode === 'token'
                    ? 'bg-[#24211D] text-white'
                    : 'bg-[#FAF7F2] border border-[#E2D9CB] text-[#5A544D]'
                }`}
              >
                Personal / Bearer Token
              </button>
              <button
                type="button"
                onClick={() => setSetupMode('oauth')}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  setupMode === 'oauth'
                    ? 'bg-[#24211D] text-white'
                    : 'bg-[#FAF7F2] border border-[#E2D9CB] text-[#5A544D]'
                }`}
              >
                OAuth App Client ID
              </button>
            </div>

            {setupMode === 'token' ? (
              <input
                type="password"
                required
                value={setupToken}
                onChange={(e) => setSetupToken(e.target.value)}
                placeholder="Paste Personal Access Token or Slack/API Bearer token…"
                className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
              />
            ) : (
              <div className="space-y-2.5">
                <div className="font-code text-[11px] bg-[#FAF7F2] border border-[#E2D9CB] rounded-2xl px-3.5 py-2 select-all">
                  Callback URI: {oauthSetupModal.redirectUri}
                </div>
                <input
                  type="text"
                  required
                  value={setupClientId}
                  onChange={(e) => setSetupClientId(e.target.value)}
                  placeholder="OAuth App Client ID"
                  className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
                />
                <input
                  type="password"
                  value={setupClientSecret}
                  onChange={(e) => setSetupClientSecret(e.target.value)}
                  placeholder="OAuth Client Secret (if required by provider)"
                  className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOauthSetupModal(null)}
                className="rounded-full bg-[#F5EFE6] px-4 py-2 text-xs font-semibold text-[#5A544D]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSetup}
                className="rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white px-5 py-2 text-xs font-semibold"
              >
                {savingSetup
                  ? 'Connecting…'
                  : setupMode === 'token'
                    ? 'Connect with Token'
                    : 'Continue to OAuth Login'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Google OAuth Client Setup Modal */}
      {googleModalConnector && (
        <div className="fixed inset-0 z-50 bg-[#24211D]/40 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveGoogleClient}
            className="muse-card rounded-3xl p-6 max-w-lg w-full space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#24211D]">
                  Sign in with Google ({googleModalConnector.name})
                </h2>
                <p className="text-xs text-[#6B655D] mt-1">
                  To open Google’s official permission window from localhost, Google requires a Google Cloud OAuth Client ID with this Authorized Redirect URI:
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGoogleModalConnector(null)}
                className="p-1.5 rounded-full hover:bg-[#F5EFE6]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="font-code text-xs bg-[#FAF7F2] border border-[#E2D9CB] rounded-2xl px-3.5 py-2.5 select-all">
              {state.oauthCallbackUrl}
            </div>

            <div className="space-y-2.5">
              <input
                type="text"
                required
                value={googleClientId}
                onChange={(e) => setGoogleClientId(e.target.value)}
                placeholder="Google OAuth Client ID (xxx.apps.googleusercontent.com)"
                className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
              />
              <input
                type="password"
                value={googleClientSecret}
                onChange={(e) => setGoogleClientSecret(e.target.value)}
                placeholder="Client Secret (optional for Web client type)"
                className="w-full rounded-2xl bg-[#FAF7F2] border border-[#E2D9CB] px-3.5 py-2.5 text-xs font-code focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGoogleModalConnector(null)}
                className="rounded-full bg-[#F5EFE6] px-4 py-2 text-xs font-semibold text-[#5A544D]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingGoogle || !googleClientId.trim()}
                className="rounded-full bg-[#24211D] hover:bg-[#3A352F] text-white px-5 py-2 text-xs font-semibold"
              >
                {savingGoogle ? 'Opening Google…' : 'Continue to Google Sign-In'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
