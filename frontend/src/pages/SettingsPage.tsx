import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  XCircle,
  Loader2,
  Plus,
  Pencil,
  Trash2,
  Layers,
  Webhook,
  Copy,
  Check,
  ShieldCheck,
  Globe,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';
import { PlatformType, type Connection } from '@/types';

export default function SettingsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const [activeTab, setActiveTab] = useState<'connections' | 'sync' | 'webhooks' | 'about'>(
    (searchParams.get('tab') as any) || 'connections'
  );
  const [copiedOnes, setCopiedOnes] = useState(false);
  const [copiedJira, setCopiedJira] = useState(false);
  const [serverHost, setServerHost] = useState<string>(() => {
    return (
      localStorage.getItem('synchub_server_host') ||
      `${window.location.protocol}//${window.location.hostname}:8000`
    );
  });

  const handleHostChange = (newVal: string) => {
    setServerHost(newVal);
    localStorage.setItem('synchub_server_host', newVal);
  };

  const cleanServerHost = (
    serverHost || `${window.location.protocol}//${window.location.hostname}:8000`
  )
    .trim()
    .replace(/\/+$/, '');
  const onesWebhookUrl = `${cleanServerHost}/api/webhooks/ones`;
  const jiraWebhookUrl = `${cleanServerHost}/api/webhooks/jira`;

  useEffect(() => {
    const tabParam = searchParams.get('tab') as any;
    if (tabParam && ['connections', 'sync', 'webhooks', 'about'].includes(tabParam)) {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  // Modal State for adding/editing connection
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [targetPlatform, setTargetPlatform] = useState<PlatformType>(PlatformType.ONES);

  // Form Fields
  const [connName, setConnName] = useState('');
  const [connBaseUrl, setConnBaseUrl] = useState('');
  const [connUsername, setConnUsername] = useState('');
  const [connToken, setConnToken] = useState('');
  const [connTeamUuid, setConnTeamUuid] = useState('');

  // Per-connection testing state: { [id: number]: { status: 'loading'|'success'|'error', msg?: string } }
  const [testStates, setTestStates] = useState<Record<number, { status: string; msg?: string }>>({});

  // Fetch all connections from database
  const { data: rawConnections = [], isLoading } = useQuery({
    queryKey: ['connections'],
    queryFn: () => api.connections.getAll(),
  });

  const connections: Connection[] = Array.isArray(rawConnections)
    ? rawConnections
    : Array.isArray((rawConnections as any)?.data)
    ? (rawConnections as any).data
    : [];

  const onesConnections = connections.filter(
    (c: Connection) => c.platform?.toLowerCase() === 'ones' || c.platform === PlatformType.ONES
  );
  const jiraConnections = connections.filter(
    (c: Connection) => c.platform?.toLowerCase() === 'jira' || c.platform === PlatformType.JIRA
  );

  // Create Connection Mutation
  const createMutation = useMutation({
    mutationFn: (payload: any) => api.connections.create(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      toast({ title: `${targetPlatform === PlatformType.ONES ? 'ONES' : 'Jira'} connection added`, variant: 'success' });
      closeModal();
    },
    onError: (e: any) => toast({ title: 'Creation failed', description: e.message, variant: 'error' }),
  });

  // Update Connection Mutation
  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: any }) => api.connections.update(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      toast({ title: 'Connection updated', variant: 'success' });
      closeModal();
    },
    onError: (e: any) => toast({ title: 'Update failed', description: e.message, variant: 'error' }),
  });

  // Delete Connection Mutation
  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.connections.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      toast({ title: 'Connection removed', variant: 'success' });
    },
    onError: (e: any) => toast({ title: 'Delete failed', description: e.message, variant: 'error' }),
  });

  const openCreateModal = (platform: PlatformType) => {
    setEditingId(null);
    setTargetPlatform(platform);
    setConnName(platform === PlatformType.ONES ? 'ONES Test Environment' : 'Jira Cloud Staging');
    setConnBaseUrl(platform === PlatformType.ONES ? 'https://' : 'https://');
    setConnUsername('');
    setConnToken('');
    setConnTeamUuid('');
    setIsModalOpen(true);
  };

  const openEditModal = (conn: Connection) => {
    setEditingId(conn.id);
    setTargetPlatform(conn.platform as PlatformType);
    setConnName(conn.name);
    setConnBaseUrl(conn.base_url);
    setConnUsername(conn.username || '');
    setConnToken(''); // masked, only filled if user wants to change
    setConnTeamUuid(conn.team_uuid || '');
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditingId(null);
    setConnName('');
    setConnBaseUrl('');
    setConnUsername('');
    setConnToken('');
    setConnTeamUuid('');
  };

  const handleSave = () => {
    if (!connName.trim() || !connBaseUrl.trim()) {
      toast({ title: 'Required fields missing', description: 'Name and Base URL are required.', variant: 'error' });
      return;
    }

    if (!editingId && !connToken.trim()) {
      toast({ title: 'API Token required', description: 'Please provide an API token / PAT.', variant: 'error' });
      return;
    }

    const payload: any = {
      name: connName.trim(),
      platform: targetPlatform,
      base_url: connBaseUrl.trim().replace(/\/+$/, ''),
      username: connUsername.trim() || null,
      team_uuid: targetPlatform === PlatformType.ONES ? connTeamUuid.trim() || null : null,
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

  // Test an existing connection
  const handleTestConnection = async (conn: Connection) => {
    setTestStates(p => ({ ...p, [conn.id]: { status: 'loading' } }));
    try {
      const res = await api.connections.test(conn.id);
      if (!res.ok) throw new Error(res.error || 'Connection failed');
      setTestStates(p => ({ ...p, [conn.id]: { status: 'success', msg: 'Verified successfully' } }));
      toast({ title: `${conn.name} verified!`, variant: 'success' });
    } catch (e: any) {
      setTestStates(p => ({ ...p, [conn.id]: { status: 'error', msg: e.message || 'Verification failed' } }));
      toast({ title: `${conn.name} check failed`, description: e.message, variant: 'error' });
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
          <Layers className="w-6 h-6 text-indigo-600" />
          Multi-Platform Connections & Environments
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Configure multiple connections (e.g. Test, Pre-Prod, Production) for ONES and Jira all in one place.
          When creating a bridge, you can choose which environment to connect and sync between.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 border-b">
        {[
          { key: 'connections', label: '🔌 Platform Environments' },
          { key: 'webhooks', label: '🪝 Webhook Settings & Setup' },
          { key: 'sync', label: '⚙️ Global Policies' },
          { key: 'about', label: 'ℹ️ About' },
        ].map(t => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key as any)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              activeTab === t.key
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'connections' && (
        <div className="space-y-8">
          {isLoading ? (
            <div className="flex justify-center p-12">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            </div>
          ) : (
            <>
              {/* ── ONES Environments ────────────────────────────────────── */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-3.5 h-3.5 rounded-full bg-purple-600 inline-block" />
                    <h2 className="text-base font-bold text-gray-900">
                      ONES.com Environments ({onesConnections.length})
                    </h2>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => openCreateModal(PlatformType.ONES)}
                    className="bg-purple-600 hover:bg-purple-700 text-white flex items-center gap-1.5 text-xs"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add ONES Environment
                  </Button>
                </div>

                {onesConnections.length === 0 ? (
                  <div className="p-8 border border-dashed border-purple-200 rounded-xl text-center bg-purple-50/20">
                    <p className="text-xs text-purple-800 font-medium">No ONES connections added yet.</p>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      Add your test, staging, or production ONES workspaces.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {onesConnections.map((c: Connection) => {
                      const tState = testStates[c.id];
                      return (
                        <Card key={c.id} className="border-purple-200 hover:shadow-md transition-shadow">
                          <CardHeader className="bg-purple-50/70 border-b border-purple-100 pb-3 flex flex-row items-start justify-between">
                            <div>
                              <CardTitle className="text-sm font-bold text-purple-950 flex items-center gap-1.5">
                                🟣 {c.name}
                              </CardTitle>
                              <p className="text-[11px] text-purple-700 font-mono mt-0.5 truncate max-w-[200px]">
                                {c.base_url}
                              </p>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => openEditModal(c)}
                                className="text-gray-400 hover:text-purple-700 p-1 rounded"
                                title="Edit Connection"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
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
                          <CardContent className="pt-3 pb-3 space-y-2 text-xs text-gray-600">
                            <div>
                              <span className="text-[11px] font-semibold text-gray-500">User ID: </span>
                              <span className="font-mono text-[11px]">{c.username || 'Not set'}</span>
                            </div>
                            {c.team_uuid && (
                              <div>
                                <span className="text-[11px] font-semibold text-gray-500">Team UUID: </span>
                                <span className="font-mono text-[11px]">{c.team_uuid}</span>
                              </div>
                            )}

                            <div className="pt-2 border-t border-gray-100 flex items-center justify-between">
                              <button
                                type="button"
                                onClick={() => handleTestConnection(c)}
                                disabled={tState?.status === 'loading'}
                                className="text-[11px] font-semibold text-purple-700 hover:underline flex items-center gap-1"
                              >
                                {tState?.status === 'loading' ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" /> Verifying...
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
                                <span className="text-[11px] text-red-600 font-medium flex items-center gap-1">
                                  <XCircle className="w-3.5 h-3.5" /> Failed
                                </span>
                              )}
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* ── Jira Environments ────────────────────────────────────── */}
              <div className="space-y-3 pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-3.5 h-3.5 rounded-full bg-sky-600 inline-block" />
                    <h2 className="text-base font-bold text-gray-900">
                      Jira Cloud Environments ({jiraConnections.length})
                    </h2>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => openCreateModal(PlatformType.JIRA)}
                    className="bg-sky-600 hover:bg-sky-700 text-white flex items-center gap-1.5 text-xs"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Jira Environment
                  </Button>
                </div>

                {jiraConnections.length === 0 ? (
                  <div className="p-8 border border-dashed border-sky-200 rounded-xl text-center bg-sky-50/20">
                    <p className="text-xs text-sky-800 font-medium">No Jira connections added yet.</p>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      Add your test, staging, or production Jira Cloud workspaces.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {jiraConnections.map((c: Connection) => {
                      const tState = testStates[c.id];
                      return (
                        <Card key={c.id} className="border-sky-200 hover:shadow-md transition-shadow">
                          <CardHeader className="bg-sky-50/70 border-b border-sky-100 pb-3 flex flex-row items-start justify-between">
                            <div>
                              <CardTitle className="text-sm font-bold text-sky-950 flex items-center gap-1.5">
                                🔵 {c.name}
                              </CardTitle>
                              <p className="text-[11px] text-sky-700 font-mono mt-0.5 truncate max-w-[200px]">
                                {c.base_url}
                              </p>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => openEditModal(c)}
                                className="text-gray-400 hover:text-sky-700 p-1 rounded"
                                title="Edit Connection"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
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
                          <CardContent className="pt-3 pb-3 space-y-2 text-xs text-gray-600">
                            <div>
                              <span className="text-[11px] font-semibold text-gray-500">Service Email: </span>
                              <span className="font-mono text-[11px]">{c.username || 'Not set'}</span>
                            </div>

                            <div className="pt-2 border-t border-gray-100 flex items-center justify-between">
                              <button
                                type="button"
                                onClick={() => handleTestConnection(c)}
                                disabled={tState?.status === 'loading'}
                                className="text-[11px] font-semibold text-sky-700 hover:underline flex items-center gap-1"
                              >
                                {tState?.status === 'loading' ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" /> Verifying...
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
                                <span className="text-[11px] text-red-600 font-medium flex items-center gap-1">
                                  <XCircle className="w-3.5 h-3.5" /> Failed
                                </span>
                              )}
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Webhooks Setup & Settings Tab */}
      {activeTab === 'webhooks' && (
        <div className="space-y-6">
          {/* Header Banner */}
          <div className="p-4 rounded-xl bg-gradient-to-r from-indigo-50 via-purple-50 to-sky-50 border border-indigo-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="p-1.5 rounded-md bg-indigo-600 text-white shadow-2xs">
                  <Webhook className="w-4 h-4" />
                </span>
                <h3 className="text-base font-bold text-gray-900">
                  Webhook Endpoints & Real-Time Setup
                </h3>
              </div>
              <p className="text-xs text-gray-600">
                Register these webhook URLs in your ONES and Jira instances to enable instant (&lt;1s) ticket synchronization.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                Webhook Receiver Active (Port 8000)
              </span>
            </div>
          </div>

          {/* Server Host / Public Address Configuration Card */}
          <Card className="border-indigo-200 bg-white shadow-xs">
            <CardHeader className="bg-indigo-50/60 border-b border-indigo-100 py-3 px-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-indigo-600" />
                  <CardTitle className="text-sm font-bold text-indigo-950">
                    SyncHub Server Base Address (Host / IP / Domain)
                  </CardTitle>
                </div>
                <span className="text-[11px] font-mono font-semibold text-indigo-700 bg-white px-2 py-0.5 rounded border border-indigo-200">
                  Network Routable Host
                </span>
              </div>
            </CardHeader>
            <CardContent className="p-4 space-y-3 text-xs">
              <div>
                <label className="text-xs font-semibold text-gray-700 block mb-1">
                  Server Address where ONES and Jira DC will post webhook events:
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={serverHost}
                    onChange={(e) => handleHostChange(e.target.value)}
                    placeholder="e.g. http://10.240.18.45:8000 or https://synchub.devops.jlr-apps.com"
                    className="flex-1 font-mono text-xs border border-gray-300 rounded-lg px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-gray-50/50"
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      toast({
                        title: 'Host Saved',
                        description: `Webhook URLs updated to: ${cleanServerHost}`,
                        variant: 'success',
                      });
                    }}
                    className="shrink-0 text-xs bg-indigo-600 hover:bg-indigo-700 text-white"
                  >
                    Save Host
                  </Button>
                </div>
                <p className="text-[11px] text-gray-500 mt-1.5">
                  <strong>Corporate JLR Server Tip:</strong> If running locally, you see <code>localhost:8000</code>. When deployed to a JLR VM or server, enter the server's routable IP (e.g. <code>http://10.240.x.x:8000</code>) or corporate domain (e.g. <code>https://synchub.devops.jlr-apps.com</code>) so ONES and Jira DC can route webhook calls to this instance.
                </p>
              </div>

              {/* Quick Preset Buttons */}
              <div className="flex items-center gap-2 pt-2 border-t border-gray-100 flex-wrap">
                <span className="text-[11px] font-medium text-gray-500">Presets:</span>
                <button
                  type="button"
                  onClick={() =>
                    handleHostChange(`${window.location.protocol}//${window.location.hostname}:8000`)
                  }
                  className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded text-[11px] font-mono border border-gray-200 transition-colors"
                >
                  Current Browser Host ({window.location.hostname}:8000)
                </button>
                <button
                  type="button"
                  onClick={() => handleHostChange('http://localhost:8000')}
                  className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded text-[11px] font-mono border border-gray-200 transition-colors"
                >
                  Localhost (http://localhost:8000)
                </button>
                <button
                  type="button"
                  onClick={() => handleHostChange('https://synchub.devops.jlr-apps.com')}
                  className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded text-[11px] font-mono border border-indigo-200 transition-colors"
                >
                  JLR Corporate Domain (https://synchub.devops.jlr-apps.com)
                </button>
              </div>
            </CardContent>
          </Card>

          {/* Webhook URLs Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* ONES Webhook Card */}
            <Card className="border-purple-200 hover:shadow-md transition-shadow">
              <CardHeader className="bg-purple-50/70 border-b border-purple-100 pb-3 flex flex-row items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-purple-600" />
                  <CardTitle className="text-sm font-bold text-purple-950">
                    ONES Platform Webhook
                  </CardTitle>
                </div>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-purple-100 text-purple-800 border border-purple-200">
                  Inbound URL
                </span>
              </CardHeader>
              <CardContent className="pt-4 pb-4 space-y-3 text-xs">
                <div>
                  <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                    Webhook Destination URL:
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={onesWebhookUrl}
                      className="flex-1 font-mono text-xs bg-gray-50 border border-purple-200 rounded-lg px-2.5 py-1.5 text-purple-900 select-all"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        navigator.clipboard.writeText(onesWebhookUrl);
                        setCopiedOnes(true);
                        setTimeout(() => setCopiedOnes(false), 2000);
                        toast({ title: 'ONES Webhook URL copied', variant: 'success' });
                      }}
                      className="shrink-0"
                    >
                      {copiedOnes ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    </Button>
                  </div>
                </div>

                <div className="p-3 bg-purple-50/40 border border-purple-100 rounded-lg space-y-1.5 text-gray-700">
                  <div className="font-semibold text-purple-900 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-purple-600" /> How to Setup in ONES:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-[11px] text-gray-600 pl-1">
                    <li>Log in to ONES with Project Admin rights.</li>
                    <li>Go to <strong>Project Settings</strong> → <strong>Integrations / Webhooks</strong>.</li>
                    <li>Click <strong>Add Webhook</strong> and paste the Destination URL above.</li>
                    <li>Select Events: <code>Issue Created</code>, <code>Issue Updated</code>.</li>
                  </ol>
                </div>
              </CardContent>
            </Card>

            {/* Jira Webhook Card */}
            <Card className="border-sky-200 hover:shadow-md transition-shadow">
              <CardHeader className="bg-sky-50/70 border-b border-sky-100 pb-3 flex flex-row items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-sky-600" />
                  <CardTitle className="text-sm font-bold text-sky-950">
                    Jira Data Center Webhook
                  </CardTitle>
                </div>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200">
                  Inbound URL
                </span>
              </CardHeader>
              <CardContent className="pt-4 pb-4 space-y-3 text-xs">
                <div>
                  <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                    Webhook Destination URL:
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={jiraWebhookUrl}
                      className="flex-1 font-mono text-xs bg-gray-50 border border-sky-200 rounded-lg px-2.5 py-1.5 text-sky-900 select-all"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        navigator.clipboard.writeText(jiraWebhookUrl);
                        setCopiedJira(true);
                        setTimeout(() => setCopiedJira(false), 2000);
                        toast({ title: 'Jira Webhook URL copied', variant: 'success' });
                      }}
                      className="shrink-0"
                    >
                      {copiedJira ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    </Button>
                  </div>
                </div>

                <div className="p-3 bg-sky-50/40 border border-sky-100 rounded-lg space-y-1.5 text-gray-700">
                  <div className="font-semibold text-sky-900 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-sky-600" /> How to Setup in Jira DC:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-[11px] text-gray-600 pl-1">
                    <li>Log in to Jira Data Center as System Administrator.</li>
                    <li>Click <strong>⚙️ (Settings)</strong> → <strong>System</strong> → <strong>WebHooks</strong>.</li>
                    <li>Click <strong>Create a WebHook</strong>, name it <code>SyncHub Bridge</code>, and paste the URL.</li>
                    <li>Set JQL filter: <code>project = SIMS</code>.</li>
                    <li>Under Issue events, check <strong>created</strong> and <strong>updated</strong>.</li>
                  </ol>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* Sync Policies Tab */}
      {activeTab === 'sync' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">Environment & Sync Architecture</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm text-gray-600">
            <p>
              Each connector bridge can now pair any <strong>ONES Environment</strong> (e.g. Test, Staging, Prod) with any <strong>Jira Environment</strong>.
            </p>
            <p className="text-xs text-gray-500">
              When establishing a bridge on the <strong>Connector Bridge</strong> screen, simply select your target environments from the connection dropdowns.
            </p>
          </CardContent>
        </Card>
      )}

      {/* About Tab */}
      {activeTab === 'about' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">About SyncHub Multi-Connection</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-gray-600">
            <p>
              SyncHub allows multi-tenant and multi-environment synchronization. You can maintain simultaneous connections for Test, Pre-Prod, and Production without config collisions.
            </p>
          </CardContent>
        </Card>
      )}

      {/* ── Add / Edit Connection Modal ────────────────────────────────────── */}
      {isModalOpen && (
        <Modal
          open={isModalOpen}
          onClose={closeModal}
          title={
            editingId
              ? `Edit ${targetPlatform === PlatformType.ONES ? 'ONES' : 'Jira'} Connection`
              : `Add New ${targetPlatform === PlatformType.ONES ? 'ONES' : 'Jira'} Environment Connection`
          }
          footer={
            <div className="flex gap-2 justify-end">
              <Button variant="ghost" size="sm" onClick={closeModal}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleSave}
                disabled={createMutation.isPending || updateMutation.isPending || !connName || !connBaseUrl}
                className={
                  targetPlatform === PlatformType.ONES
                    ? 'bg-purple-600 hover:bg-purple-700 text-white'
                    : 'bg-sky-600 hover:bg-sky-700 text-white'
                }
              >
                {createMutation.isPending || updateMutation.isPending
                  ? 'Saving...'
                  : editingId
                  ? 'Save Changes'
                  : 'Add Connection'}
              </Button>
            </div>
          }
        >
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                Environment Name / Label <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={connName}
                onChange={e => setConnName(e.target.value)}
                placeholder={
                  targetPlatform === PlatformType.ONES ? 'e.g. ONES Test, ONES Pre-Prod' : 'e.g. Jira Staging, Jira Prod'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                Base URL <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={connBaseUrl}
                onChange={e => setConnBaseUrl(e.target.value)}
                placeholder={
                  targetPlatform === PlatformType.ONES ? 'https://your-team.ones.com' : 'https://your-domain.atlassian.net'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                {targetPlatform === PlatformType.ONES ? 'User UUID' : 'Username / Service Account (Optional for DC PAT)'}
              </label>
              <input
                type="text"
                value={connUsername}
                onChange={e => setConnUsername(e.target.value)}
                placeholder={
                  targetPlatform === PlatformType.ONES
                    ? 'ONES user UUID'
                    : 'Jira username or admin email'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              />
            </div>

            {targetPlatform === PlatformType.ONES && (
              <div>
                <label className="block font-semibold text-gray-700 mb-1">Team UUID</label>
                <input
                  type="text"
                  value={connTeamUuid}
                  onChange={e => setConnTeamUuid(e.target.value)}
                  placeholder="ONES Team UUID (e.g. 2QvM1Bn8)"
                  className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="block font-semibold text-gray-700 mb-1">
                {targetPlatform === PlatformType.ONES
                  ? 'Personal Access Token / PAT'
                  : 'Personal Access Token (PAT) / API Token'}{' '}
                {!editingId && <span className="text-red-500">*</span>}
              </label>
              <input
                type="password"
                value={connToken}
                onChange={e => setConnToken(e.target.value)}
                placeholder={
                  editingId
                    ? '•••••••• (leave blank to keep existing)'
                    : targetPlatform === PlatformType.JIRA
                    ? 'Enter Jira Data Center PAT or Cloud API token'
                    : 'Enter API token'
                }
                className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-none font-mono"
              />
              {targetPlatform === PlatformType.JIRA && (
                <p className="text-[11px] text-gray-400 mt-1">
                  💡 Jira Data Center uses Bearer PAT auth with REST API v2. Jira Cloud uses Basic Auth with REST API v3.
                </p>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
