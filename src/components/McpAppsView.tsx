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
