import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
  Settings as SettingsIcon,
  Webhook,
  Copy,
  Check,
  ShieldCheck,
  Globe,
  RefreshCw,
  Plug,
  ArrowRight,
  GitMerge,
  Clock,
  Activity,
  Loader2,
  Info,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/components/ui/Toast';

type SettingsTab = 'webhooks' | 'sync' | 'about';

export default function SettingsPage() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const initialTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    initialTab === 'sync' || initialTab === 'about' ? initialTab : 'webhooks'
  );
  const [copiedOnes, setCopiedOnes] = useState(false);
  const [copiedJira, setCopiedJira] = useState(false);
  const defaultOrigin =
    window.location.port === '5173'
      ? `${window.location.protocol}//${window.location.hostname}:8000`
      : window.location.origin;

  const [serverHost, setServerHost] = useState<string>(() => {
    return localStorage.getItem('synchub_server_host') || defaultOrigin;
  });

  const handleHostChange = (newVal: string) => {
    setServerHost(newVal);
    localStorage.setItem('synchub_server_host', newVal);
  };

  const cleanServerHost = (serverHost || defaultOrigin)
    .trim()
    .replace(/\/+$/, '');
  const onesWebhookUrl = `${cleanServerHost}/api/webhooks/ones`;
  const jiraWebhookUrl = `${cleanServerHost}/api/webhooks/jira`;

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'webhooks' || tabParam === 'sync' || tabParam === 'about') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  // Fetch global backend runtime config (non-sensitive metadata)
  const { data: configResponse, isLoading: isConfigLoading } = useQuery({
    queryKey: ['config'],
    queryFn: () => api.config.get(),
  });
  const runtimeConfig = (configResponse as any)?.data ?? configResponse ?? {};

  const pollNowMutation = useMutation({
    mutationFn: () => api.sync.poll({ sync: true, lookback_minutes: 15 }),
    onSuccess: (res: any) => {
      const data = res?.data ?? res;
      const detected = data?.events_detected ?? data?.total_events ?? 0;
      toast({
        title: 'Reconciliation poll completed',
        description: `Checked recent updates across enabled bridges (${detected} event(s) scanned).`,
        variant: 'success',
      });
    },
    onError: (e: any) =>
      toast({ title: 'Manual poll failed', description: e.message, variant: 'error' }),
  });

  const reloadConfigMutation = useMutation({
    mutationFn: () => api.config.reload(),
    onSuccess: () => {
      toast({ title: 'Mapping configuration reloaded', variant: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Reload failed', description: e.message, variant: 'error' }),
  });

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <SettingsIcon className="w-6 h-6 text-indigo-600" />
            Settings & Global Configuration
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Configure SyncHub&apos;s routable webhook host, inbound webhook setup, and global sync
            runtime controls.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => navigate('/connectors')}
          className="flex items-center gap-1.5 self-start"
        >
          <Plug className="w-4 h-4 text-brand-600" />
          Manage Connectors <ArrowRight className="w-3.5 h-3.5" />
        </Button>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 border-b">
        {[
          { key: 'webhooks', label: '🪝 Webhooks & Server Host' },
          { key: 'sync', label: '⚙️ Sync & Polling Runtime' },
          { key: 'about', label: 'ℹ️ System Overview' },
        ].map((t) => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key as SettingsTab)}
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

      {/* Webhooks & Server Host Tab */}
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
                Set your public SyncHub address below, then register inbound webhooks in ONES and Jira
                for instant (&lt;1s) synchronization.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                Webhook Receiver Active (Port 8000)
              </span>
            </div>
          </div>

          {/* Multi-connection pointer */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-700">
            <div className="flex items-start sm:items-center gap-2.5">
              <Plug className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5 sm:mt-0" />
              <span>
                Connecting multiple Jira or ONES workspaces (e.g. <strong>Jira ↔ Jira</strong>)?
                Connection-specific webhook URLs (<code>/api/webhooks/&#123;platform&#125;/&#123;id&#125;</code>)
                and repository credentials are managed on the <strong>Connectors</strong> page.
              </span>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate('/connectors')}
              className="text-xs text-indigo-700 hover:bg-indigo-50 shrink-0 self-start sm:self-center"
            >
              Open Connectors <ArrowRight className="w-3.5 h-3.5 ml-1" />
            </Button>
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
                  Used by Connectors &amp; Webhooks
                </span>
              </div>
            </CardHeader>
            <CardContent className="p-4 space-y-3 text-xs">
              <div>
                <label className="text-xs font-semibold text-gray-700 block mb-1">
                  Server Address where ONES and Jira will post webhook events:
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={serverHost}
                    onChange={(e) => handleHostChange(e.target.value)}
                    placeholder="e.g. http://10.240.18.45:8000 or https://synchub.your-company.com"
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
                  <strong>Tip:</strong> Locally this defaults to <code>localhost:8000</code>. When
                  deployed to a server, enter the routable IP or domain so external ONES and Jira
                  instances can reach SyncHub.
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
              </div>
            </CardContent>
          </Card>

          {/* Default / Global Webhook URLs Grid */}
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
                    Default Webhook Destination URL:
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
                      {copiedOnes ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </Button>
                  </div>
                </div>

                <div className="p-3 bg-purple-50/40 border border-purple-100 rounded-lg space-y-1.5 text-gray-700">
                  <div className="font-semibold text-purple-900 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-purple-600" /> How to Setup in ONES:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-[11px] text-gray-600 pl-1">
                    <li>Log in to ONES with Project Admin rights.</li>
                    <li>
                      Go to <strong>Project Settings</strong> → <strong>Integrations / Webhooks</strong>.
                    </li>
                    <li>
                      Click <strong>Add Webhook</strong> and paste the Destination URL (or the
                      per-connection URL from <strong>Connectors</strong>).
                    </li>
                    <li>
                      Select Events: <code>Issue Created</code>, <code>Issue Updated</code>.
                    </li>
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
                    Jira Webhook
                  </CardTitle>
                </div>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200">
                  Inbound URL
                </span>
              </CardHeader>
              <CardContent className="pt-4 pb-4 space-y-3 text-xs">
                <div>
                  <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                    Default Webhook Destination URL:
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
                      {copiedJira ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </Button>
                  </div>
                </div>

                <div className="p-3 bg-sky-50/40 border border-sky-100 rounded-lg space-y-1.5 text-gray-700">
                  <div className="font-semibold text-sky-900 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-sky-600" /> How to Setup in Jira:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-[11px] text-gray-600 pl-1">
                    <li>Log in to Jira Cloud or Data Center as System Administrator.</li>
                    <li>
                      Click <strong>Settings (⚙️)</strong> → <strong>System</strong> →{' '}
                      <strong>WebHooks</strong>.
                    </li>
                    <li>
                      Click <strong>Create a WebHook</strong> and paste the Destination URL (or the
                      per-connection URL from <strong>Connectors</strong> for Jira ↔ Jira).
                    </li>
                    <li>
                      Optionally scope JQL filter (e.g. <code>project = MYPROJ</code>).
                    </li>
                    <li>
                      Under Issue events, check <strong>created</strong> and <strong>updated</strong>.
                    </li>
                  </ol>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* Sync & Polling Runtime Tab */}
      {activeTab === 'sync' && (
        <div className="space-y-4">
          {isConfigLoading ? (
            <div className="flex justify-center p-10">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-xs font-semibold uppercase tracking-wider text-gray-500 flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-indigo-600" />
                      Runtime Environment
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-lg font-bold text-gray-900 capitalize">
                        {runtimeConfig.environment || 'development'}
                      </span>
                      <Badge variant="success">Active</Badge>
                    </div>
                    <p className="text-xs text-gray-500">
                      Controlled by backend <code>ENVIRONMENT</code> configuration.
                    </p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-xs font-semibold uppercase tracking-wider text-gray-500 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-indigo-600" />
                      Reconciliation Poller
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-1">
                    <div className="text-lg font-bold text-gray-900">Every 60s</div>
                    <p className="text-xs text-gray-500">
                      15-minute sliding lookback window (fallback if webhooks are unavailable).
                    </p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-xs font-semibold uppercase tracking-wider text-gray-500 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                      Conflict &amp; Loop Policy
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-1">
                    <div className="text-lg font-bold text-gray-900 font-mono">
                      {runtimeConfig.conflict_resolution || 'last_write_wins'}
                    </div>
                    <p className="text-xs text-gray-500">
                      Hash-based delta diffing + scoped loop guard (service-account + debounce).
                    </p>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base font-semibold">
                    Manual Runtime Actions
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-4 text-sm text-gray-600">
                  <div className="space-y-1 max-w-xl">
                    <p className="font-medium text-gray-900">
                      Trigger an immediate poll cycle or hot-reload mapping YAML
                    </p>
                    <p className="text-xs text-gray-500">
                      Useful right after setting up a new bridge or editing field mappings when you
                      don&apos;t want to wait for the next 60-second background cycle.
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => reloadConfigMutation.mutate()}
                      disabled={reloadConfigMutation.isPending}
                      className="flex items-center gap-1.5"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          reloadConfigMutation.isPending ? 'animate-spin' : ''
                        }`}
                      />
                      Reload YAML Config
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => pollNowMutation.mutate()}
                      disabled={pollNowMutation.isPending}
                      className="flex items-center gap-1.5"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${pollNowMutation.isPending ? 'animate-spin' : ''}`}
                      />
                      Run Poll Cycle Now
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}

      {/* System Overview Tab */}
      {activeTab === 'about' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Info className="w-4 h-4 text-indigo-600" />
              About SyncHub Architecture
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm text-gray-600">
            <p>
              SyncHub separates <strong>Repository Connectors</strong>, <strong>Project Bridges</strong>,
              and <strong>Global Settings</strong> so multi-environment teams can scale cleanly:
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div
                onClick={() => navigate('/connectors')}
                className="p-3.5 rounded-lg border border-gray-200 hover:border-indigo-300 cursor-pointer transition-colors"
              >
                <div className="font-semibold text-gray-900 flex items-center gap-1.5 mb-1">
                  <Plug className="w-3.5 h-3.5 text-indigo-600" /> 1. Connectors
                </div>
                Register and test Jira Cloud/DC and ONES workspaces and copy per-connection webhook URLs.
              </div>
              <div
                onClick={() => navigate('/projects')}
                className="p-3.5 rounded-lg border border-gray-200 hover:border-indigo-300 cursor-pointer transition-colors"
              >
                <div className="font-semibold text-gray-900 flex items-center gap-1.5 mb-1">
                  <GitMerge className="w-3.5 h-3.5 text-indigo-600" /> 2. Connector Bridge
                </div>
                Pair <strong>ONES ↔ Jira</strong> or <strong>Jira ↔ Jira</strong> projects, issue
                types, field mappings, and dropdown values.
              </div>
              <div
                onClick={() => setActiveTab('webhooks')}
                className="p-3.5 rounded-lg border border-gray-200 hover:border-indigo-300 cursor-pointer transition-colors"
              >
                <div className="font-semibold text-gray-900 flex items-center gap-1.5 mb-1">
                  <Webhook className="w-3.5 h-3.5 text-indigo-600" /> 3. Settings
                </div>
                Configure your routable server host, global webhooks, and run manual reconciliation polls.
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
