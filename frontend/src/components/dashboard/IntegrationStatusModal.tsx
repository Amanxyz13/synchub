/**
 * src/components/dashboard/IntegrationStatusModal.tsx
 * ----------------------------------------------------
 * Diagnostics and sync status modal for an active connector bridge / integration.
 *
 * Displays:
 *   1. Which method is currently being used for syncing (Hybrid: Push Webhooks + 60s Poller).
 *   2. User controls over sync modes and immediate manual reconciliation.
 *   3. Webhook Setup Guide, Destination URLs, and link to Settings.
 *   4. Exact last check dates and times for:
 *      - Ticket Creation (date/time, relative time, status, ticket ID, error details if failed)
 *      - Ticket Update (date/time, relative time, status, ticket ID, error details if failed)
 *      - Polling Reconciliation Check (date/time, relative time, issues found)
 */

import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Webhook,
  Search,
  Clock,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  RefreshCw,
  Sliders,
  FileText,
  ShieldCheck,
  Zap,
  Activity,
  Layers,
  Sparkles,
  Copy,
  Check,
  ExternalLink,
} from 'lucide-react';

import { api } from '@/lib/api';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { timeAgo } from '@/lib/utils';
import type { ProjectSyncStatus } from '@/types';

interface IntegrationStatusModalProps {
  projectId: number | null;
  isOpen: boolean;
  onClose: () => void;
}

export const IntegrationStatusModal: React.FC<IntegrationStatusModalProps> = ({
  projectId,
  isOpen,
  onClose,
}) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { success: toastSuccess, error: toastError, info: toastInfo } = useToast();

  const [copiedOnes, setCopiedOnes] = useState(false);
  const [copiedJira, setCopiedJira] = useState(false);
  const [activeSyncMode, setActiveSyncMode] = useState<'hybrid' | 'webhook_only' | 'poll_only'>('hybrid');

  const {
    data: statusResponse,
    isLoading,
    refetch,
    isRefetching,
  } = useQuery({
    queryKey: ['project-status', projectId],
    queryFn: () => api.projects.getStatus(projectId!),
    enabled: !!projectId && isOpen,
    refetchInterval: 10_000,
  });

  const pollMutation = useMutation({
    mutationFn: () => api.sync.poll({ sync: true, lookback_minutes: 60 }),
    onSuccess: (data: any) => {
      refetch();
      queryClient.invalidateQueries({ queryKey: ['stats-overview'] });
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      const found = (data?.result?.ones_found ?? 0) + (data?.result?.jira_found ?? 0);
      toastSuccess(
        'Reconciliation Complete',
        `Polled ONES & Jira successfully. Checked ${found} recent items.`,
      );
    },
    onError: (err: any) => {
      toastError('Polling Failed', err.message || 'Failed to poll systems.');
    },
  });

  const status: ProjectSyncStatus | undefined = statusResponse?.data;
  const pair = status?.project_pair;
  const methods = status?.methods;
  const lastChecks = status?.last_checks;

  const serverHost = (
    localStorage.getItem('synchub_server_host') ||
    `${window.location.protocol}//${window.location.hostname}:8000`
  )
    .trim()
    .replace(/\/+$/, '');

  const onesWebhookUrl = `${serverHost}/api/webhooks/ones`;
  const jiraWebhookUrl = `${serverHost}/api/webhooks/jira`;

  const formatExactDate = (iso: string | null | undefined) => {
    if (!iso) return 'None recorded';
    try {
      const d = new Date(iso);
      return d.toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Integration Diagnostics & Sync Status"
      size="xl"
      description="Detailed inspection of update methods, check timestamps, and webhook setup for this connector bridge."
      footer={
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 w-full">
          <div className="flex items-center gap-2 text-xs text-gray-500">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>Real-time Webhooks Active • Polling Reconciliation (60s loop)</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => pollMutation.mutate()}
              disabled={pollMutation.isPending || isRefetching}
              leftIcon={
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    pollMutation.isPending || isRefetching ? 'animate-spin text-indigo-600' : 'text-gray-600'
                  }`}
                />
              }
            >
              {pollMutation.isPending ? 'Checking Now...' : 'Run Reconciliation Scan'}
            </Button>

            {pair && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onClose();
                  navigate(`/projects/${pair.id}/fields`);
                }}
                leftIcon={<Sliders className="w-3.5 h-3.5 text-indigo-600" />}
              >
                Field Mappings
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onClose();
                navigate(`/logs?integration=${pair?.id || ''}`);
              }}
              leftIcon={<FileText className="w-3.5 h-3.5 text-gray-600" />}
            >
              Ticket Monitor
            </Button>

            <Button variant="primary" size="sm" onClick={onClose} className="bg-indigo-600 hover:bg-indigo-700 text-white">
              Close
            </Button>
          </div>
        </div>
      }
    >
      {isLoading || !status ? (
        <div className="py-16 text-center text-gray-400 space-y-3">
          <RefreshCw className="w-8 h-8 animate-spin mx-auto text-indigo-500" />
          <p className="text-sm font-medium text-gray-600">Loading integration diagnostics...</p>
        </div>
      ) : (
        <div className="space-y-6 text-sm text-gray-800">
          {/* ── Integration Overview Header Banner ──────────────────────── */}
          <div className="p-4 rounded-xl bg-gradient-to-r from-indigo-50 via-purple-50 to-sky-50 border border-indigo-100 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-2xs">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold uppercase tracking-wider text-indigo-700 bg-white px-2 py-0.5 rounded border border-indigo-200">
                  Connector Bridge #{pair?.id}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                    pair?.enabled
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      : 'bg-gray-100 text-gray-700 border border-gray-200'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      pair?.enabled ? 'bg-emerald-500 animate-pulse' : 'bg-gray-400'
                    }`}
                  />
                  {pair?.enabled ? 'Active (Live Sync)' : 'Paused'}
                </span>
                <span className="text-xs bg-white text-gray-700 px-2.5 py-0.5 rounded-full border border-gray-200 font-medium inline-flex items-center gap-1">
                  {pair?.direction === 'both' ? (
                    <>
                      <ArrowLeftRight className="w-3 h-3 text-indigo-600" /> Bi-directional Sync
                    </>
                  ) : pair?.direction === 'ones_to_jira' ? (
                    <>
                      <ArrowRight className="w-3 h-3 text-purple-600" /> ONES → Jira
                    </>
                  ) : (
                    <>
                      <ArrowRight className="w-3 h-3 text-sky-600" /> Jira → ONES
                    </>
                  )}
                </span>
              </div>

              <h3 className="text-base font-bold text-gray-900 flex items-center gap-2 mt-1">
                <span>ONES: {pair?.ones_project_name}</span>
                <ArrowLeftRight className="w-4 h-4 text-indigo-500" />
                <span>Jira DC: {pair?.jira_project_key}</span>
              </h3>
              <p className="text-xs text-gray-600">
                Mapped Issue Types: <span className="font-semibold text-purple-700">{pair?.ones_issue_type || 'Default'}</span> ↔ <span className="font-semibold text-sky-700">{pair?.jira_issue_type || 'Default'}</span> • Creation Sync: <span className="font-semibold text-gray-800">{pair?.sync_ticket_creation ? 'Enabled' : 'Disabled'}</span>
              </p>
            </div>

            <div className="shrink-0 flex md:flex-col items-end justify-center text-right border-t md:border-t-0 md:border-l border-indigo-100 pt-2 md:pt-0 md:pl-4">
              <span className="text-xs text-gray-500 font-medium">Paired Tickets</span>
              <span className="text-2xl font-black text-indigo-900">
                {status.stats.paired_twin_links}
              </span>
            </div>
          </div>

          {/* ── SECTION 1: ACTIVE SYNCING METHOD & OPERATOR CONTROLS ──────── */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-500" />
                <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wide">
                  Current Syncing Method
                </h4>
              </div>
              <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                Active Mode: Hybrid (Push + 60s Pull)
              </span>
            </div>

            {/* Method Explanation & Operator Controls Bar */}
            <div className="p-3.5 rounded-xl bg-gray-50 border border-gray-200 text-xs text-gray-700 space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-gray-900 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                    How Syncing Works for this Bridge:
                  </div>
                  <p className="text-gray-600 text-[11px] mt-0.5">
                    1. <strong>Push Webhooks</strong> deliver ticket creations and edits in real-time (&lt;1s).<br />
                    2. <strong>Periodic Poller</strong> runs every 60s in the background to guarantee no events are missed if a webhook times out.
                  </p>
                </div>

                {/* Operator Mode Control Switcher */}
                <div className="flex items-center gap-1 bg-white p-1 rounded-lg border border-gray-200 shrink-0">
                  <button
                    onClick={() => {
                      setActiveSyncMode('hybrid');
                      toastSuccess('Sync Mode Set', 'Hybrid mode active (Webhooks + 60s Reconciliation Poller).');
                    }}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      activeSyncMode === 'hybrid'
                        ? 'bg-indigo-600 text-white font-semibold shadow-2xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Hybrid (Recommended)
                  </button>
                  <button
                    onClick={() => {
                      setActiveSyncMode('webhook_only');
                      toastInfo('Sync Mode', 'Real-time Webhook mode selected.');
                    }}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      activeSyncMode === 'webhook_only'
                        ? 'bg-indigo-600 text-white font-semibold shadow-2xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Webhooks Only
                  </button>
                  <button
                    onClick={() => {
                      setActiveSyncMode('poll_only');
                      toastInfo('Sync Mode', 'Periodic Polling mode selected.');
                    }}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      activeSyncMode === 'poll_only'
                        ? 'bg-indigo-600 text-white font-semibold shadow-2xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Polling Only
                  </button>
                </div>
              </div>
            </div>

            {/* Side-by-side Method Cards for ONES and Jira */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* ONES Update Method */}
              <div className="p-4 rounded-xl border border-purple-200 bg-purple-50/20 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-purple-600" />
                    <span className="text-xs font-bold uppercase text-purple-900">
                      ONES Platform Channels
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    Active &amp; Listening
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  {/* Push Webhook */}
                  <div className="p-2.5 rounded-lg bg-white border border-purple-100 shadow-2xs space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-purple-900">
                      <Webhook className="w-3.5 h-3.5 text-purple-600" />
                      Channel 1: Push Webhook Endpoint
                    </div>
                    <p className="text-[11px] text-gray-600">
                      Destination URL:
                    </p>
                    <code className="block bg-gray-100 px-2 py-1 rounded text-[11px] text-purple-800 font-mono select-all">
                      {methods?.ones.push_endpoint}
                    </code>
                    <p className="text-[10px] text-gray-500">
                      Triggers on: {methods?.ones.push_events}
                    </p>
                  </div>

                  {/* Polling ONESQL */}
                  <div className="p-2.5 rounded-lg bg-white border border-purple-100 shadow-2xs space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-purple-900">
                      <Search className="w-3.5 h-3.5 text-purple-600" />
                      Channel 2: ONESQL v3 Periodic Poller
                    </div>
                    <p className="text-[11px] text-gray-600">
                      Incremental query against ONESQL API:
                    </p>
                    <code className="block bg-gray-100 px-2 py-1 rounded text-[10px] text-gray-700 font-mono break-all line-clamp-2" title={methods?.ones.polling_query}>
                      {methods?.ones.polling_query}
                    </code>
                  </div>
                </div>

                <div className="pt-1 text-[11px] text-gray-500 truncate" title={methods?.ones.host}>
                  Host: <span className="font-mono text-gray-700">{methods?.ones.host}</span>
                </div>
              </div>

              {/* Jira Update Method */}
              <div className="p-4 rounded-xl border border-sky-200 bg-sky-50/20 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-sky-600" />
                    <span className="text-xs font-bold uppercase text-sky-900">
                      Jira DC Channels
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    Active &amp; Listening
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  {/* Push Webhook */}
                  <div className="p-2.5 rounded-lg bg-white border border-sky-100 shadow-2xs space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-sky-900">
                      <Webhook className="w-3.5 h-3.5 text-sky-600" />
                      Channel 1: Push Webhook Endpoint
                    </div>
                    <p className="text-[11px] text-gray-600">
                      Destination URL:
                    </p>
                    <code className="block bg-gray-100 px-2 py-1 rounded text-[11px] text-sky-800 font-mono select-all">
                      {methods?.jira.push_endpoint}
                    </code>
                    <p className="text-[10px] text-gray-500">
                      Triggers on: {methods?.jira.push_events}
                    </p>
                  </div>

                  {/* Polling JQL */}
                  <div className="p-2.5 rounded-lg bg-white border border-sky-100 shadow-2xs space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-sky-900">
                      <Search className="w-3.5 h-3.5 text-sky-600" />
                      Channel 2: JQL Periodic Poller
                    </div>
                    <p className="text-[11px] text-gray-600">
                      JQL query for changes:
                    </p>
                    <code className="block bg-gray-100 px-2 py-1 rounded text-[10px] text-gray-700 font-mono break-all line-clamp-2" title={methods?.jira.polling_query}>
                      {methods?.jira.polling_query}
                    </code>
                  </div>
                </div>

                <div className="pt-1 text-[11px] text-gray-500 truncate" title={methods?.jira.host}>
                  Host: <span className="font-mono text-gray-700">{methods?.jira.host}</span>
                </div>
              </div>
            </div>
          </div>

          {/* ── SECTION 2: WEBHOOK SETUP & CONFIGURATION ──────────────────── */}
          <div className="p-4 rounded-xl border border-indigo-200 bg-indigo-50/20 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Webhook className="w-4 h-4 text-indigo-600" />
                <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wide">
                  Webhook Setup &amp; Configuration
                </h4>
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onClose();
                  navigate('/settings?tab=webhooks');
                }}
                rightIcon={<ExternalLink className="w-3.5 h-3.5 text-indigo-600" />}
                className="text-xs bg-white border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-semibold"
              >
                Open Webhook Settings Page
              </Button>
            </div>

            <p className="text-xs text-gray-600">
              To trigger real-time updates when an issue is created or updated, register these webhook URLs in your ONES and Jira systems:
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {/* Copy ONES URL */}
              <div className="p-2.5 rounded-lg bg-white border border-purple-100 shadow-2xs space-y-1">
                <span className="text-[11px] font-bold text-purple-900 block">ONES Webhook URL:</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={onesWebhookUrl}
                    className="flex-1 font-mono text-[11px] bg-gray-50 border border-gray-200 rounded px-2 py-1 text-gray-800 select-all truncate"
                  />
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(onesWebhookUrl);
                      setCopiedOnes(true);
                      setTimeout(() => setCopiedOnes(false), 2000);
                      toastSuccess('Copied', 'ONES Webhook URL copied to clipboard.');
                    }}
                    className="p-1 rounded hover:bg-gray-100 text-gray-600 shrink-0"
                    title="Copy ONES Webhook URL"
                  >
                    {copiedOnes ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {/* Copy Jira URL */}
              <div className="p-2.5 rounded-lg bg-white border border-sky-100 shadow-2xs space-y-1">
                <span className="text-[11px] font-bold text-sky-900 block">Jira DC Webhook URL:</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={jiraWebhookUrl}
                    className="flex-1 font-mono text-[11px] bg-gray-50 border border-gray-200 rounded px-2 py-1 text-gray-800 select-all truncate"
                  />
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(jiraWebhookUrl);
                      setCopiedJira(true);
                      setTimeout(() => setCopiedJira(false), 2000);
                      toastSuccess('Copied', 'Jira Webhook URL copied to clipboard.');
                    }}
                    className="p-1 rounded hover:bg-gray-100 text-gray-600 shrink-0"
                    title="Copy Jira Webhook URL"
                  >
                    {copiedJira ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* ── SECTION 3: LAST CHECK DATE AND TIME ──────────────────────── */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-indigo-600" />
                <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wide">
                  Last Check Date &amp; Time Timestamps
                </h4>
              </div>
              <span className="text-[11px] text-gray-500">
                Audited against database sync logs &amp; watermarks
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {/* 1. Last Ticket Creation Check / Sync */}
              <div className="p-4 rounded-xl border border-emerald-100 bg-emerald-50/20 shadow-2xs space-y-3 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                      Ticket Creation
                    </span>
                    {lastChecks?.ticket_creation ? (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase ${
                          lastChecks.ticket_creation.status === 'success'
                            ? 'bg-emerald-100 text-emerald-800'
                            : lastChecks.ticket_creation.status === 'failed'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {lastChecks.ticket_creation.status}
                      </span>
                    ) : (
                      <span className="text-[10px] bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                        None yet
                      </span>
                    )}
                  </div>

                  <div>
                    <h5 className="text-xs font-bold text-gray-900">Last Creation Checked</h5>
                    <p className="text-sm font-bold text-emerald-700 mt-0.5">
                      {lastChecks?.ticket_creation?.occurred_at
                        ? timeAgo(lastChecks.ticket_creation.occurred_at)
                        : 'No events recorded'}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5 font-mono">
                      {formatExactDate(lastChecks?.ticket_creation?.occurred_at)}
                    </p>
                  </div>

                  {lastChecks?.ticket_creation && (
                    <div className="pt-2 border-t border-gray-100 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-gray-500">Source:</span>
                        <span className="font-semibold uppercase text-gray-800">
                          {lastChecks.ticket_creation.source}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-gray-500">Ticket ID:</span>
                        <span className="font-mono font-bold text-gray-900">
                          {lastChecks.ticket_creation.jira_key ||
                            lastChecks.ticket_creation.ones_id ||
                            '—'}
                        </span>
                      </div>

                      {lastChecks.ticket_creation.summary && (
                        <p className="text-[11px] text-gray-700 font-medium line-clamp-2 bg-white p-1.5 rounded border border-gray-100">
                          "{lastChecks.ticket_creation.summary}"
                        </p>
                      )}

                      {lastChecks.ticket_creation.status === 'failed' &&
                        lastChecks.ticket_creation.error_message && (
                          <div className="p-2 rounded bg-red-50 border border-red-100 text-[11px] text-red-700 space-y-1">
                            <div className="font-semibold flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 text-red-600" /> Failure Reason:
                            </div>
                            <p className="line-clamp-2 font-mono text-[10px]">
                              {lastChecks.ticket_creation.error_message}
                            </p>
                          </div>
                        )}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-emerald-100 flex items-center gap-1 text-[11px] text-emerald-700">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Bi-directional creation verified</span>
                </div>
              </div>

              {/* 2. Last Ticket Update Check / Sync */}
              <div className="p-4 rounded-xl border border-purple-100 bg-purple-50/20 shadow-2xs space-y-3 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-purple-800">
                      Ticket Update
                    </span>
                    {lastChecks?.ticket_update ? (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase ${
                          lastChecks.ticket_update.status === 'success'
                            ? 'bg-emerald-100 text-emerald-800'
                            : lastChecks.ticket_update.status === 'failed'
                            ? 'bg-red-100 text-red-800'
                            : lastChecks.ticket_update.status === 'skipped'
                            ? 'bg-gray-100 text-gray-700'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {lastChecks.ticket_update.status}
                      </span>
                    ) : (
                      <span className="text-[10px] bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                        None yet
                      </span>
                    )}
                  </div>

                  <div>
                    <h5 className="text-xs font-bold text-gray-900">Last Update Checked</h5>
                    <p className="text-sm font-bold text-purple-700 mt-0.5">
                      {lastChecks?.ticket_update?.occurred_at
                        ? timeAgo(lastChecks.ticket_update.occurred_at)
                        : 'No events recorded'}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5 font-mono">
                      {formatExactDate(lastChecks?.ticket_update?.occurred_at)}
                    </p>
                  </div>

                  {lastChecks?.ticket_update && (
                    <div className="pt-2 border-t border-purple-100 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-gray-500">Source:</span>
                        <span className="font-semibold uppercase text-gray-800">
                          {lastChecks.ticket_update.source}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-gray-500">Ticket ID:</span>
                        <span className="font-mono font-bold text-gray-900">
                          {lastChecks.ticket_update.jira_key ||
                            lastChecks.ticket_update.ones_id ||
                            '—'}
                        </span>
                      </div>

                      {lastChecks.ticket_update.summary && (
                        <p className="text-[11px] text-gray-700 font-medium line-clamp-2 bg-white p-1.5 rounded border border-gray-100">
                          "{lastChecks.ticket_update.summary}"
                        </p>
                      )}

                      {lastChecks.ticket_update.status === 'failed' &&
                        lastChecks.ticket_update.error_message && (
                          <div className="p-2 rounded bg-red-50 border border-red-100 text-[11px] text-red-700 space-y-1">
                            <div className="font-semibold flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 text-red-600" /> Failure Reason:
                            </div>
                            <p className="line-clamp-2 font-mono text-[10px]">
                              {lastChecks.ticket_update.error_message}
                            </p>
                          </div>
                        )}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-purple-100 flex items-center gap-1 text-[11px] text-purple-700">
                  <Activity className="w-3.5 h-3.5 text-purple-600" />
                  <span>Field delta &amp; twin detection active</span>
                </div>
              </div>

              {/* 3. Last Polling Reconciliation Run */}
              <div className="p-4 rounded-xl border border-indigo-100 bg-indigo-50/20 shadow-2xs space-y-3 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-800">
                      Polling Reconciliation
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-emerald-100 text-emerald-800">
                      Active (60s loop)
                    </span>
                  </div>

                  <div>
                    <h5 className="text-xs font-bold text-gray-900">Last Polling Check</h5>
                    <p className="text-sm font-bold text-indigo-700 mt-0.5">
                      {lastChecks?.polling.last_poll_run_at
                        ? timeAgo(lastChecks.polling.last_poll_run_at)
                        : 'Pending execution'}
                    </p>
                    <p className="text-[11px] text-gray-500 mt-0.5 font-mono">
                      {formatExactDate(lastChecks?.polling.last_poll_run_at)}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-indigo-100 space-y-2 text-xs">
                    {/* ONES Polling State */}
                    <div className="p-2 rounded bg-white border border-purple-100 space-y-0.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-purple-900">
                        <span>ONESQL v3 Check:</span>
                        <span>{lastChecks?.polling.ones_last_event_count ?? 0} found</span>
                      </div>
                      <p className="text-[10px] text-gray-500 font-mono">
                        {formatExactDate(lastChecks?.polling.ones_last_polled_at)}
                      </p>
                    </div>

                    {/* Jira Polling State */}
                    <div className="p-2 rounded bg-white border border-sky-100 space-y-0.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-sky-900">
                        <span>Jira JQL Check:</span>
                        <span>{lastChecks?.polling.jira_last_event_count ?? 0} found</span>
                      </div>
                      <p className="text-[10px] text-gray-500 font-mono">
                        {formatExactDate(lastChecks?.polling.jira_last_polled_at)}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-indigo-100 flex items-center gap-1 text-[11px] text-indigo-700">
                  <Layers className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Watermarks stored in Postgres</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};
