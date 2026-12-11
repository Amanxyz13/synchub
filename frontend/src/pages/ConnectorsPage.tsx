/**
 * frontend/src/pages/ConnectorsPage.tsx
 * -------------------------------------
 * Available Connectors Catalog & Repository Connection Manager.
 *
 * Features:
 *   - Displays available platform connectors (Jira, ONES) with interactive brand icons
 *   - Clicking any connector icon opens the repository configuration modal for that platform
 *   - Supports testing credentials live inside the modal before saving
 *   - Lists all configured Jira / ONES repository connections with health checks,
 *     connection-scoped webhook URLs, edit, and delete actions
 */

import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plug,
  Plus,
  CheckCircle2,
  XCircle,
  Loader2,
  Pencil,
  Trash2,
  ArrowRight,
  Copy,
  Check,
  ShieldCheck,
  Server,
  Globe,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/components/ui/Toast';
import { PlatformType, type Connection } from '@/types';

/* ── Brand SVG Icons ─────────────────────────────────────────────────────── */

const JiraLogoIcon: React.FC<{ className?: string }> = ({ className = 'w-9 h-9' }) => (
  <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <path
      d="M27.3 14.9L17.1 4.7 16 3.6 8.3 11.3 4.7 14.9a1.55 1.55 0 000 2.2l7 7L16 28.4l7.7-7.7.1-.1 3.5-3.5a1.55 1.55 0 000-2.2zM16 19.7L12.3 16 16 12.3 19.7 16 16 19.7z"
      fill="currentColor"
    />
  </svg>
);

const OnesLogoIcon: React.FC<{ className?: string }> = ({ className = 'w-9 h-9' }) => (
  <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <path
      d="M16 3L27.26 9.5V22.5L16 29L4.74 22.5V9.5L16 3Z"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinejoin="round"
    />
    <circle cx="16" cy="16" r="4.5" fill="currentColor" />
  </svg>
);

/* ── Available Connectors Catalog Definition ─────────────────────────────── */

interface ConnectorCatalogItem {
  platform: PlatformType;
  name: string;
  subtitle: string;
  description: string;
  authBadge: string;
  icon: React.FC<{ className?: string }>;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  hoverRing: string;
  buttonClass: string;
  urlPlaceholder: string;
  defaultLabel: string;
}

const CONNECTOR_CATALOG: ConnectorCatalogItem[] = [
  {
    platform: PlatformType.JIRA,
    name: 'Atlassian Jira',
    subtitle: 'Jira Cloud (v3) & Jira Data Center / Server (v2)',
    description:
      'Connect any Jira workspace or on-prem Data Center instance to discover projects, custom fields, statuses, and transitions.',
    authBadge: 'PAT / API Token',
    icon: JiraLogoIcon,
    accentBg: 'bg-sky-50',
    accentText: 'text-sky-600',
    accentBorder: 'border-sky-200',
    hoverRing: 'hover:border-sky-400 hover:ring-2 hover:ring-sky-100',
    buttonClass: 'bg-sky-600 hover:bg-sky-700 text-white',
    urlPlaceholder: 'https://jira.your-company.com or https://your-org.atlassian.net',
    defaultLabel: 'Jira Repository',
  },
  {
    platform: PlatformType.ONES,
    name: 'ONES.com',
    subtitle: 'ONES Enterprise OpenAPI v2 & ONESQL v3',
    description:
      'Connect a ONES team workspace using an API token to sync issues, custom fields, dropdown options, and status workflows.',
    authBadge: 'Bearer / Ones-Auth-Token',
    icon: OnesLogoIcon,
    accentBg: 'bg-purple-50',
    accentText: 'text-purple-600',
    accentBorder: 'border-purple-200',
    hoverRing: 'hover:border-purple-400 hover:ring-2 hover:ring-purple-100',
    buttonClass: 'bg-purple-600 hover:bg-purple-700 text-white',
    urlPlaceholder: 'https://your-team.ones.com',
    defaultLabel: 'ONES Workspace',
  },
];

/* ── Main Page Component ─────────────────────────────────────────────────── */

export default function ConnectorsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformType>(PlatformType.JIRA);

  // Form fields
  const [connName, setConnName] = useState('');
  const [connBaseUrl, setConnBaseUrl] = useState('');
  const [connUsername, setConnUsername] = useState('');
  const [connToken, setConnToken] = useState('');
  const [connTeamUuid, setConnTeamUuid] = useState('');

  // Live modal test status
  const [modalTestStatus, setModalTestStatus] = useState<{
    status: 'idle' | 'loading' | 'success' | 'error';
    message?: string;
  }>({ status: 'idle' });

  // Card test & webhook copy state
  const [cardTestStates, setCardTestStates] = useState<
    Record<number, { status: string; msg?: string }>
  >({});
  const [copiedWebhookId, setCopiedWebhookId] = useState<number | null>(null);

  const defaultOrigin =
    window.location.port === '5173'
      ? `${window.location.protocol}//${window.location.hostname}:8000`
      : window.location.origin;

  const serverHost = (localStorage.getItem('synchub_server_host') || defaultOrigin)
    .trim()
    .replace(/\/+$/, '');

  // Query configured connections
  const { data: rawConnections = [], isLoading } = useQuery({
    queryKey: ['connections'],
    queryFn: () => api.connections.getAll(),
  });

  const connections: Connection[] = Array.isArray(rawConnections)
    ? rawConnections
    : Array.isArray((rawConnections as any)?.data)
    ? (rawConnections as any).data
    : [];

  const createMutation = useMutation({
    mutationFn: (payload: object) => api.connections.create(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      toast({
        title: `${selectedPlatform === PlatformType.JIRA ? 'Jira' : 'ONES'} repository connected`,
        variant: 'success',
      });
      closeModal();
    },
    onError: (e: any) =>
      toast({ title: 'Failed to save repository', description: e.message, variant: 'error' }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: object }) =>
      api.connections.update(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      toast({ title: 'Repository connection updated', variant: 'success' });
      closeModal();
    },
    onError: (e: any) =>
      toast({ title: 'Update failed', description: e.message, variant: 'error' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.connections.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      toast({ title: 'Repository connection removed', variant: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Delete failed', description: e.message, variant: 'error' }),
  });

  const openConnectorModal = (platform: PlatformType) => {
    const meta = CONNECTOR_CATALOG.find((c) => c.platform === platform);
    setEditingId(null);
    setSelectedPlatform(platform);
    setConnName(meta?.defaultLabel || '');
    setConnBaseUrl('https://');
    setConnUsername('');
    setConnToken('');
    setConnTeamUuid('');
    setModalTestStatus({ status: 'idle' });
    setIsModalOpen(true);
  };

  const openEditModal = (conn: Connection) => {
    setEditingId(conn.id);
    setSelectedPlatform(conn.platform as PlatformType);
    setConnName(conn.name);
    setConnBaseUrl(conn.base_url);
    setConnUsername(conn.username || '');
    setConnToken('');
    setConnTeamUuid(conn.team_uuid || '');
    setModalTestStatus({ status: 'idle' });
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditingId(null);
    setModalTestStatus({ status: 'idle' });
  };

  const handleModalTest = async () => {
    if (!connBaseUrl.trim()) {
      setModalTestStatus({ status: 'error', message: 'Enter a Base URL first.' });
      return;
    }

    setModalTestStatus({ status: 'loading' });
    try {
      // If editing and user did not re-type the token, test the saved DB connection
      if (editingId && !connToken.trim()) {
        const res = await api.connections.test(editingId);
        if (!res.ok) throw new Error(res.error || 'Connection verification failed');
        setModalTestStatus({ status: 'success', message: 'Saved credentials verified!' });
        return;
      }

      if (!connToken.trim()) {
        throw new Error('Please enter an API Token / PAT to test.');
      }

      const cleanUrl = connBaseUrl.trim().replace(/\/+$/, '');
      if (selectedPlatform === PlatformType.ONES) {
        const res = await api.connections.testOnes({
          base_url: cleanUrl,
          user_id: connUsername.trim(),
          auth_token: connToken.trim(),
          team_uuid: connTeamUuid.trim(),
        });
        if (!res.ok) throw new Error(res.error || 'ONES connection failed');
        setModalTestStatus({ status: 'success', message: 'ONES token verified successfully!' });
      } else {
        const res = await api.connections.testJira({
          base_url: cleanUrl,
          email: connUsername.trim(),
          api_token: connToken.trim(),
        });
        if (res.ok === false) throw new Error(res.error || 'Jira connection failed');
        const userLabel = res.display_name || res.name || res.email || 'Authenticated';
        setModalTestStatus({
          status: 'success',
          message: `Connected to Jira (${userLabel})`,
        });
      }
    } catch (e: any) {
      setModalTestStatus({ status: 'error', message: e.message || 'Connection test failed' });
    }
  };

  const handleSave = () => {
    if (!connName.trim() || !connBaseUrl.trim()) {
      toast({
        title: 'Required fields missing',
        description: 'Repository Name and Base URL are required.',
        variant: 'error',
      });
      return;
    }
    if (!editingId && !connToken.trim()) {
      toast({
        title: 'API Token required',
        description: 'Please enter a Personal Access Token / API Token.',
        variant: 'error',
      });
      return;
    }

    const payload: any = {
      name: connName.trim(),
      platform: selectedPlatform,
      base_url: connBaseUrl.trim().replace(/\/+$/, ''),
      username: connUsername.trim() || null,
      team_uuid: selectedPlatform === PlatformType.ONES ? connTeamUuid.trim() || null : null,
    };

    if (connToken.trim()) {
      payload.api_token = connToken.trim();
    }

    if (editingId) {
      updateMutation.mutate({ id: editingId, payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const handleCardTest = async (conn: Connection) => {
    setCardTestStates((p) => ({ ...p, [conn.id]: { status: 'loading' } }));
    try {
      const res = await api.connections.test(conn.id);
      if (res.ok === false) throw new Error(res.error || 'Connection failed');
      setCardTestStates((p) => ({
        ...p,
        [conn.id]: { status: 'success', msg: 'Verified' },
      }));
      toast({ title: `${conn.name} verified!`, variant: 'success' });
    } catch (e: any) {
      setCardTestStates((p) => ({
        ...p,
        [conn.id]: { status: 'error', msg: e.message || 'Failed' },
      }));
      toast({ title: `${conn.name} check failed`, description: e.message, variant: 'error' });
    }
  };

  const activeCatalogMeta = CONNECTOR_CATALOG.find((c) => c.platform === selectedPlatform);

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-8">
      {/* ── Page Header ──────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <Plug className="w-6 h-6 text-brand-600" />
            Connectors & Repositories
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Select a connector icon below to register a new Jira or ONES repository, then bridge any
            projects across your connected environments.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate('/settings?tab=webhooks')}
            className="flex items-center gap-1.5 text-gray-600"
          >
            <Globe className="w-4 h-4 text-indigo-600" />
            Webhook Host Settings
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigate('/projects')}
            className="flex items-center gap-1.5"
          >
            Go to Connector Bridge <ArrowRight className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* ── 1. Available Connectors Catalog (Click Icon to Add Repo) ─────── */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">
            Available Connectors — Click an icon to add repository details
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {CONNECTOR_CATALOG.map((item) => {
            const Icon = item.icon;
            const count = connections.filter(
              (c) => c.platform?.toLowerCase() === item.platform,
            ).length;

            return (
              <Card
                key={item.platform}
                hoverable
                onClick={() => openConnectorModal(item.platform)}
                className={`border ${item.accentBorder} ${item.hoverRing} transition-all group`}
              >
                <CardContent className="p-5">
                  <div className="flex items-start gap-4">
                    {/* Clickable Brand Icon Tile */}
                    <div
                      className={`w-16 h-16 rounded-2xl ${item.accentBg} ${item.accentText} border ${item.accentBorder} flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform shadow-sm`}
                    >
                      <Icon className="w-9 h-9" />
                    </div>

                    {/* Details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-gray-900">{item.name}</h3>
                        <Badge variant={count > 0 ? 'success' : 'default'}>
                          {count} {count === 1 ? 'Repo' : 'Repos'}
                        </Badge>
                      </div>
                      <p className="text-xs font-medium text-gray-500 mt-0.5">{item.subtitle}</p>
                      <p className="text-xs text-gray-600 mt-2 leading-relaxed">
                        {item.description}
                      </p>

                      <div className="mt-4 flex items-center justify-between">
                        <span className="text-[11px] font-mono text-gray-400">
                          {item.authBadge}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg ${item.buttonClass} shadow-sm`}
                        >
                          <Plus className="w-3.5 h-3.5" /> Add Repository
                        </span>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      {/* ── 2. Configured Repository Connections ─────────────────────────── */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">
            Connected Repositories ({connections.length})
          </h2>
        </div>

        {isLoading ? (
          <div className="flex justify-center p-12">
            <Loader2 className="w-6 h-6 animate-spin text-brand-600" />
          </div>
        ) : connections.length === 0 ? (
          <Card className="border-dashed border-gray-300 bg-gray-50/50">
            <CardContent className="py-12 text-center">
              <Server className="w-10 h-10 text-gray-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-gray-700">
                No repositories connected yet
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Click the <strong>Atlassian Jira</strong> or <strong>ONES.com</strong> icon above
                to configure your first repository connection.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {connections.map((c: Connection) => {
              const isOnes = c.platform?.toLowerCase() === PlatformType.ONES;
              const Icon = isOnes ? OnesLogoIcon : JiraLogoIcon;
              const tState = cardTestStates[c.id];
              const webhookUrl = `${serverHost}/api/webhooks/${isOnes ? 'ones' : 'jira'}/${c.id}`;

              return (
                <Card
                  key={c.id}
                  className={`border ${
                    isOnes ? 'border-purple-200' : 'border-sky-200'
                  } flex flex-col justify-between hover:shadow-md transition-shadow`}
                >
                  <CardHeader
                    className={`${
                      isOnes
                        ? 'bg-purple-50/70 border-b border-purple-100'
                        : 'bg-sky-50/70 border-b border-sky-100'
                    } pb-3 flex flex-row items-start justify-between gap-2`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                          isOnes
                            ? 'bg-purple-100 text-purple-700'
                            : 'bg-sky-100 text-sky-700'
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <CardTitle className="text-sm font-bold text-gray-900 truncate">
                          {c.name}
                        </CardTitle>
                        <p
                          className={`text-[11px] font-mono truncate ${
                            isOnes ? 'text-purple-700' : 'text-sky-700'
                          }`}
                        >
                          {c.base_url}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditModal(c)}
                        className="text-gray-400 hover:text-gray-700 p-1 rounded"
                        title="Edit Connection"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirm(`Delete connection "${c.name}"?`)) {
                            deleteMutation.mutate(c.id);
                          }
                        }}
                        className="text-gray-400 hover:text-red-600 p-1 rounded"
                        title="Delete Connection"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </CardHeader>

                  <CardContent className="pt-3 pb-3 space-y-2 text-xs text-gray-600 flex-1">
                    <div>
                      <span className="text-[11px] font-semibold text-gray-500">
                        {isOnes ? 'User ID: ' : 'Account / Username: '}
                      </span>
                      <span className="font-mono text-[11px]">{c.username || 'PAT / Token'}</span>
                    </div>

                    {isOnes && c.team_uuid && (
                      <div>
                        <span className="text-[11px] font-semibold text-gray-500">Team UUID: </span>
                        <span className="font-mono text-[11px]">{c.team_uuid}</span>
                      </div>
                    )}

                    <div className="pt-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 block mb-1">
                        Connection Webhook URL
                      </span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          readOnly
                          value={webhookUrl}
                          className="flex-1 font-mono text-[10px] bg-gray-50 border border-gray-200 rounded px-2 py-1 text-gray-600 select-all"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(webhookUrl);
                            setCopiedWebhookId(c.id);
                            setTimeout(() => setCopiedWebhookId(null), 2000);
                            toast({ title: 'Webhook URL copied', variant: 'success' });
                          }}
                          className="p-1.5 rounded border border-gray-200 hover:bg-gray-100 text-gray-500"
                          title="Copy Webhook URL"
                        >
                          {copiedWebhookId === c.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </div>
                  </CardContent>

                  <CardFooter className="py-2.5 px-4 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => handleCardTest(c)}
                      disabled={tState?.status === 'loading'}
                      className={`text-[11px] font-semibold hover:underline flex items-center gap-1 ${
                        isOnes ? 'text-purple-700' : 'text-sky-700'
                      }`}
                    >
                      {tState?.status === 'loading' ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" /> Testing...
                        </>
                      ) : (
                        'Test Connectivity'
                      )}
                    </button>

                    {tState?.status === 'success' && (
                      <span className="text-[11px] text-emerald-600 font-medium flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Verified
                      </span>
                    )}
                    {tState?.status === 'error' && (
                      <span
                        className="text-[11px] text-red-600 font-medium flex items-center gap-1 truncate max-w-[140px]"
                        title={tState.msg}
                      >
                        <XCircle className="w-3.5 h-3.5 shrink-0" /> Failed
                      </span>
                    )}
                  </CardFooter>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Add / Edit Repository Modal ──────────────────────────────────── */}
      {isModalOpen && (
        <Modal
          open={isModalOpen}
          onClose={closeModal}
          title={
            editingId
              ? `Edit ${activeCatalogMeta?.name || ''} Repository`
              : `Connect ${activeCatalogMeta?.name || ''} Repository`
          }
          footer={
            <div className="flex items-center justify-between w-full gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleModalTest}
                disabled={modalTestStatus.status === 'loading'}
                className="flex items-center gap-1.5"
              >
                {modalTestStatus.status === 'loading' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Testing...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5" /> Test Connection
                  </>
                )}
              </Button>

              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={closeModal}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  onClick={handleSave}
                  disabled={
                    createMutation.isPending ||
                    updateMutation.isPending ||
                    !connName.trim() ||
                    !connBaseUrl.trim()
                  }
                  className={activeCatalogMeta?.buttonClass || ''}
                >
                  {createMutation.isPending || updateMutation.isPending
                    ? 'Saving...'
                    : editingId
                    ? 'Save Changes'
                    : 'Save Repository'}
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-4 text-xs">
            {/* Selected Connector Banner */}
            {activeCatalogMeta && (
              <div
                className={`flex items-center gap-3 p-3 rounded-xl border ${activeCatalogMeta.accentBg} ${activeCatalogMeta.accentBorder}`}
              >
                <div className={activeCatalogMeta.accentText}>
                  <activeCatalogMeta.icon className="w-7 h-7" />
                </div>
                <div>
                  <div className="font-bold text-gray-900">{activeCatalogMeta.name}</div>
                  <div className="text-[11px] text-gray-600">{activeCatalogMeta.subtitle}</div>
                </div>
              </div>
            )}

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                Repository / Environment Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={connName}
                onChange={(e) => setConnName(e.target.value)}
                placeholder={
                  selectedPlatform === PlatformType.ONES
                    ? 'e.g. ONES Test, ONES Production'
                    : 'e.g. Jira Sandbox, Jira Pre-Prod'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                Base URL <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={connBaseUrl}
                onChange={(e) => setConnBaseUrl(e.target.value)}
                placeholder={activeCatalogMeta?.urlPlaceholder}
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:outline-none font-mono"
              />
            </div>

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                {selectedPlatform === PlatformType.ONES
                  ? 'ONES User UUID'
                  : 'Username / Email (Optional for Jira DC PAT)'}
              </label>
              <input
                type="text"
                value={connUsername}
                onChange={(e) => setConnUsername(e.target.value)}
                placeholder={
                  selectedPlatform === PlatformType.ONES
                    ? 'e.g. YPyQn2pn'
                    : 'e.g. svc-sync@company.com or jira_username'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:outline-none"
              />
            </div>

            {selectedPlatform === PlatformType.ONES && (
              <div>
                <label className="block font-semibold text-gray-700 mb-1">Team UUID</label>
                <input
                  type="text"
                  value={connTeamUuid}
                  onChange={(e) => setConnTeamUuid(e.target.value)}
                  placeholder="e.g. 2QvM1Bn8"
                  className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:outline-none font-mono"
                />
              </div>
            )}

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                Personal Access Token (PAT) / API Token{' '}
                {!editingId && <span className="text-red-500">*</span>}
              </label>
              <input
                type="password"
                value={connToken}
                onChange={(e) => setConnToken(e.target.value)}
                placeholder={
                  editingId ? '•••••••• (leave blank to keep existing)' : 'Enter API Token / PAT'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:outline-none font-mono"
              />
              {selectedPlatform === PlatformType.JIRA && (
                <p className="text-[11px] text-gray-400 mt-1">
                  Jira Data Center uses Bearer PAT (API v2); Jira Cloud uses Basic Auth (API v3).
                </p>
              )}
            </div>

            {/* Live Test Feedback Banner */}
            {modalTestStatus.status === 'success' && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{modalTestStatus.message}</span>
              </div>
            )}
            {modalTestStatus.status === 'error' && (
              <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-800 flex items-center gap-2">
                <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{modalTestStatus.message}</span>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
