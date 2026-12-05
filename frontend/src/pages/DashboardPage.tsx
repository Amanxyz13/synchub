/**
 * src/pages/DashboardPage.tsx
 * ----------------------------
 * Main Dashboard for SyncHub (ONES ↔ Jira Integration).
 *
 * Layout:
 *   1. Page Header (Poll Now, New Bridge)
 *   2. Ticket Sync Status Cards at the top (Clicking any status filters tickets in Ticket Monitor)
 *   3. Active Integrations Space with Diagnostics, Field Mappings, and direct Ticket Filter
 */

import React from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  AlertCircle,
  Clock,
  ArrowLeftRight,
  ArrowRight,
  Sliders,
  FileText,
  Play,
  Pause,
  Plus,
  RefreshCw,
  GitMerge,
  Radio,
  Zap,
  Activity,
  Calendar,
  History,
} from 'lucide-react';

import { api, statsApi } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { IntegrationStatusModal } from '@/components/dashboard/IntegrationStatusModal';
import type { ProjectPair, OverviewStats } from '@/types';

const POLL_INTERVAL = 15_000;

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { success: toastSuccess, error: toastError } = useToast();
  const [selectedProjectId, setSelectedProjectId] = React.useState<number | null>(null);
  const [timeframe, setTimeframe] = React.useState<'today' | 'all_time'>('today');

  // 1. Overview Telemetry
  const { data: rawOverview, isLoading: overviewLoading } = useQuery({
    queryKey: ['stats-overview'],
    queryFn: statsApi.getOverview,
    refetchInterval: POLL_INTERVAL,
  });

  const overview: OverviewStats | undefined = (rawOverview as any)?.data || rawOverview;

  // 2. Active Integrations (Project Pairs)
  const { data: projectsData, isLoading: projectsLoading } = useQuery({
    queryKey: ['projects'],
    queryFn: api.projects.getAll,
    refetchInterval: POLL_INTERVAL,
  });

  const projects: ProjectPair[] = projectsData?.data || [];
  const activeIntegrations = projects.filter((p) => p.enabled);

  // 3. Toggle Project Bridge Active/Paused Mutation
  const toggleMutation = useMutation({
    mutationFn: (id: number) => api.projects.toggle(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      toastSuccess('Status Updated', 'Integration bridge status toggled successfully.');
    },
    onError: (err: any) => {
      toastError('Update Failed', err.message || 'Failed to toggle integration bridge status.');
    },
  });

  // 4. Instant Polling Scan Mutation
  const pollMutation = useMutation({
    mutationFn: async () => {
      return await api.sync.poll({ sync: true, lookback_minutes: 60 });
    },
    onSuccess: (res: any) => {
      const stats = res?.result;
      const onesCount = stats?.ones_processed || 0;
      const jiraCount = stats?.jira_processed || 0;
      const onesFound = stats?.ones_found || 0;
      const jiraFound = stats?.jira_found || 0;
      toastSuccess(
        'Reconciliation Scan Complete',
        `Scanned: ${onesFound} ONES issue(s), ${jiraFound} Jira issue(s). Synced/verified: ${onesCount + jiraCount}.`,
      );
      queryClient.invalidateQueries({ queryKey: ['stats-overview'] });
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['sync-logs-summary'] });
    },
    onError: (err: any) => {
      toastError('Reconciliation Failed', err.message || 'Error executing polling scan.');
    },
  });

  return (
    <div className="space-y-6 animate-fade-in max-w-7xl mx-auto p-4 sm:p-6">
      {/* ── Page Header ─────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-2 border-b border-gray-200">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-gray-900">
              Sync Hub Dashboard
            </h1>
            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
              ONES ↔ Jira
            </span>
          </div>
          <p className="text-sm text-gray-500 mt-0.5">
            Real-time ticket synchronization status, active connector bridges, and diagnostics
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => pollMutation.mutate()}
            loading={pollMutation.isPending}
            leftIcon={<Radio className={`w-3.5 h-3.5 text-indigo-600 ${pollMutation.isPending ? 'animate-spin' : ''}`} />}
            className="text-xs h-9 bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
          >
            Poll Now
          </Button>

          <Button
            variant="primary"
            size="sm"
            onClick={() => navigate('/projects')}
            leftIcon={<Plus className="w-4 h-4" />}
            className="text-xs h-9 bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
          >
            New Integration Bridge
          </Button>
        </div>
      </div>

      {/* ── 1. TICKET SYNC STATUS CARDS AT THE TOP ────────────────────── */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-1">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-700">
                Ticket Synchronization Status
              </span>
              <span className="text-xs text-gray-400 font-normal">
                (Click any status to filter in Ticket Monitor)
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              {timeframe === 'today'
                ? "Showing synchronization metrics recorded since 00:00 UTC today."
                : "Showing cumulative all-time synchronization metrics across the system."}
            </p>
          </div>

          {/* Timeframe Toggle: Today vs All Time */}
          <div className="inline-flex items-center p-1 bg-gray-100/90 border border-gray-200/90 rounded-xl shadow-2xs self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setTimeframe('today')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                timeframe === 'today'
                  ? 'bg-white text-indigo-600 shadow-xs border border-gray-200/80'
                  : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              Today
            </button>
            <button
              type="button"
              onClick={() => setTimeframe('all_time')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                timeframe === 'all_time'
                  ? 'bg-white text-indigo-600 shadow-xs border border-gray-200/80'
                  : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              All Time
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 1: Synced (Today / All Time) */}
          <div
            onClick={() => navigate('/logs?section=success')}
            className="bg-emerald-50/60 hover:bg-emerald-100/60 border border-emerald-200 hover:border-emerald-400 rounded-xl p-4 sm:p-5 shadow-2xs hover:shadow-md transition-all cursor-pointer group relative overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                {timeframe === 'today' ? 'Synced Today' : 'Synced All Time'}
              </span>
              <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
                <CheckCircle2 className="w-5 h-5" />
              </div>
            </div>

            <div className="mt-2 flex items-baseline gap-2">
              {overviewLoading ? (
                <div className="h-8 w-16 bg-emerald-200/50 rounded animate-pulse" />
              ) : (
                <span className="text-3xl font-extrabold tracking-tight text-emerald-950">
                  {(timeframe === 'today'
                    ? (overview?.synced_today ?? 0)
                    : (overview?.synced_all_time ?? 0)
                  ).toLocaleString()}
                </span>
              )}
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-200/80 text-emerald-900 border border-emerald-300">
                {timeframe === 'today'
                  ? `${overview?.success_rate ?? 100}% Success`
                  : `${overview?.success_rate_all_time ?? 100}% All-Time Success`}
              </span>
            </div>

            <div className="mt-2 pt-2 border-t border-emerald-200/60 flex items-center justify-between text-xs text-emerald-700 font-medium">
              <span>{timeframe === 'today' ? "Completed today's sync cycles" : "Total successful sync cycles"}</span>
              <span className="group-hover:translate-x-1 transition-transform flex items-center gap-0.5 font-bold">
                View tickets <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </div>

          {/* Card 2: In-Flight / Pending */}
          <div
            onClick={() => navigate('/logs?section=pending')}
            className="bg-amber-50/60 hover:bg-amber-100/60 border border-amber-200 hover:border-amber-400 rounded-xl p-4 sm:p-5 shadow-2xs hover:shadow-md transition-all cursor-pointer group relative overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-amber-800">
                In-Flight / Pending
              </span>
              <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
                <Clock className="w-5 h-5" />
              </div>
            </div>

            <div className="mt-2 flex items-baseline gap-2">
              {overviewLoading ? (
                <div className="h-8 w-16 bg-amber-200/50 rounded animate-pulse" />
              ) : (
                <span className="text-3xl font-extrabold tracking-tight text-amber-950">
                  {(overview?.pending ?? 0).toLocaleString()}
                </span>
              )}
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-200/80 text-amber-900 border border-amber-300">
                Active Queue
              </span>
            </div>

            <div className="mt-2 pt-2 border-t border-amber-200/60 flex items-center justify-between text-xs text-amber-700 font-medium">
              <span>Queue latency &lt;1s</span>
              <span className="group-hover:translate-x-1 transition-transform flex items-center gap-0.5 font-bold">
                View tickets <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </div>

          {/* Card 3: Errors / Needs Review */}
          <div
            onClick={() => navigate('/logs?section=failed')}
            className="bg-rose-50/60 hover:bg-rose-100/60 border border-rose-200 hover:border-rose-400 rounded-xl p-4 sm:p-5 shadow-2xs hover:shadow-md transition-all cursor-pointer group relative overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-rose-800">
                {timeframe === 'today' ? 'Errors Today' : 'Errors All Time'}
              </span>
              <div className="w-10 h-10 rounded-xl bg-rose-500 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
                <AlertCircle className="w-5 h-5" />
              </div>
            </div>

            <div className="mt-2 flex items-baseline gap-2">
              {overviewLoading ? (
                <div className="h-8 w-16 bg-rose-200/50 rounded animate-pulse" />
              ) : (
                <span className="text-3xl font-extrabold tracking-tight text-rose-950">
                  {(timeframe === 'today'
                    ? (overview?.errors_today ?? 0)
                    : (overview?.errors_all_time ?? 0)
                  ).toLocaleString()}
                </span>
              )}
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-rose-200/80 text-rose-900 border border-rose-300">
                DLQ: {overview?.dlq_items ?? 0}
              </span>
            </div>

            <div className="mt-2 pt-2 border-t border-rose-200/60 flex items-center justify-between text-xs text-rose-700 font-medium">
              <span>{timeframe === 'today' ? "Failures recorded today" : "Total historical failures"}</span>
              <span className="group-hover:translate-x-1 transition-transform flex items-center gap-0.5 font-bold">
                View failed <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </div>

          {/* Card 4: Total Active Twin Links */}
          <div
            onClick={() => navigate('/logs?section=all')}
            className="bg-indigo-50/60 hover:bg-indigo-100/60 border border-indigo-200 hover:border-indigo-400 rounded-xl p-4 sm:p-5 shadow-2xs hover:shadow-md transition-all cursor-pointer group relative overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-indigo-800">
                Active Twin Links
              </span>
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
                <ArrowLeftRight className="w-5 h-5" />
              </div>
            </div>

            <div className="mt-2 flex items-baseline gap-2">
              {overviewLoading ? (
                <div className="h-8 w-16 bg-indigo-200/50 rounded animate-pulse" />
              ) : (
                <span className="text-3xl font-extrabold tracking-tight text-indigo-950">
                  {(overview?.total_twin_links ?? 0).toLocaleString()}
                </span>
              )}
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-indigo-200/80 text-indigo-900 border border-indigo-300">
                Paired Tickets
              </span>
            </div>

            <div className="mt-2 pt-2 border-t border-indigo-200/60 flex items-center justify-between text-xs text-indigo-700 font-medium">
              <span>ONES ↔ Jira mapped issues</span>
              <span className="group-hover:translate-x-1 transition-transform flex items-center gap-0.5 font-bold">
                View all <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── 2. ACTIVE INTEGRATIONS SPACE ──────────────────────────────── */}
      <Card className="border border-gray-200 shadow-xs overflow-hidden">
        <CardHeader className="bg-gradient-to-r from-gray-50 via-indigo-50/30 to-purple-50/20 border-b border-gray-200 px-5 py-4 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-2xs">
              <GitMerge className="w-4 h-4" />
            </div>
            <div>
              <CardTitle className="text-base font-bold text-gray-900">
                Active Integrations
              </CardTitle>
              <p className="text-xs text-gray-500 mt-0.5">
                Connected connector bridges currently syncing between ONES and Jira
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1.5 font-mono">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              {activeIntegrations.length} Active {activeIntegrations.length === 1 ? 'Bridge' : 'Bridges'}
            </span>
            <Link
              to="/projects"
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline flex items-center gap-1 ml-2"
            >
              Manage all <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </CardHeader>

        <CardContent className="p-5">
          {projectsLoading ? (
            <div className="py-12 text-center text-gray-400 text-sm">
              <RefreshCw className="w-6 h-6 animate-spin mx-auto text-indigo-500 mb-2" />
              Loading active integrations...
            </div>
          ) : projects.length === 0 ? (
            <div className="py-12 text-center flex flex-col items-center justify-center gap-3">
              <div className="w-12 h-12 rounded-full bg-indigo-50 text-indigo-500 flex items-center justify-center">
                <GitMerge className="w-6 h-6" />
              </div>
              <h3 className="text-base font-semibold text-gray-900">No Integrations Configured</h3>
              <p className="text-xs text-gray-500 max-w-sm">
                Connect your first ONES project and Jira project pair to establish bi-directional ticket synchronization.
              </p>
              <Button
                variant="primary"
                size="sm"
                onClick={() => navigate('/projects')}
                leftIcon={<Plus className="w-4 h-4" />}
                className="mt-2 bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                Create Connector Bridge
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {projects.map((proj) => {
                const isActive = proj.enabled;
                const isBidirectional = proj.direction === 'both' || proj.direction === 'bidirectional';

                return (
                  <div
                    key={proj.id}
                    onClick={() => setSelectedProjectId(proj.id)}
                    className={`rounded-xl border p-4.5 transition-all cursor-pointer group relative ${
                      isActive
                        ? 'border-indigo-200 bg-gradient-to-br from-white via-indigo-50/20 to-purple-50/15 shadow-xs hover:border-indigo-400 hover:shadow-md'
                        : 'border-gray-200 bg-gray-50/80 opacity-75 hover:border-gray-300'
                    }`}
                  >
                    {/* Top Status & Direction Bar */}
                    <div className="flex items-center justify-between pb-3 border-b border-gray-100">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                            isActive
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              : 'bg-gray-100 text-gray-600 border border-gray-200'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActive ? 'bg-emerald-500 animate-pulse' : 'bg-gray-400'
                            }`}
                          />
                          {isActive ? 'Active (Live Sync)' : 'Paused'}
                        </span>

                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-700 bg-white px-2 py-0.5 rounded border border-gray-200 shadow-2xs">
                          {isBidirectional ? (
                            <>
                              <ArrowLeftRight className="w-3 h-3 text-indigo-600" />
                              Bi-directional
                            </>
                          ) : proj.direction === 'ones_to_jira' ? (
                            <>
                              <ArrowRight className="w-3 h-3 text-purple-600" />
                              ONES → Jira
                            </>
                          ) : (
                            <>
                              <ArrowRight className="w-3 h-3 text-sky-600" />
                              Jira → ONES
                            </>
                          )}
                        </span>
                      </div>

                      {/* Pause / Resume Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleMutation.mutate(proj.id);
                        }}
                        disabled={toggleMutation.isPending}
                        className={`text-xs px-2.5 py-1 rounded-md font-medium border transition-colors flex items-center gap-1 ${
                          isActive
                            ? 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                        }`}
                        title={isActive ? 'Pause synchronization' : 'Resume synchronization'}
                      >
                        {isActive ? (
                          <>
                            <Pause className="w-3 h-3 text-gray-500" /> Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3 text-emerald-600" /> Resume
                          </>
                        )}
                      </button>
                    </div>

                    {/* Bridge Connection Pairing Details */}
                    <div className="py-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        {/* ONES System Side */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-purple-600 shrink-0" />
                            <span className="text-[11px] uppercase font-bold text-purple-700">ONES Platform</span>
                          </div>
                          <h4 className="text-sm font-bold text-gray-900 truncate mt-0.5">
                            {proj.ones_project_name || 'ONES Project'}
                          </h4>
                          <p className="text-[11px] text-gray-500 font-mono truncate">
                            UUID: {proj.ones_project_uuid}
                          </p>
                        </div>

                        {/* Bridge Arrow */}
                        <div className="w-8 h-8 rounded-full bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600 shrink-0 group-hover:scale-110 transition-transform shadow-2xs">
                          <ArrowLeftRight className="w-4 h-4" />
                        </div>

                        {/* Jira System Side */}
                        <div className="flex-1 min-w-0 text-right">
                          <div className="flex items-center gap-1.5 justify-end">
                            <span className="text-[11px] uppercase font-bold text-sky-700">Jira DC</span>
                            <span className="w-2 h-2 rounded-full bg-sky-600 shrink-0" />
                          </div>
                          <h4 className="text-sm font-bold text-gray-900 truncate mt-0.5">
                            Project: {proj.jira_project_key}
                          </h4>
                          <p className="text-[11px] text-gray-500 font-mono truncate">
                            Type: {proj.jira_issue_type || 'Story'}
                          </p>
                        </div>
                      </div>

                      {/* Configuration Badges */}
                      <div className="flex items-center gap-2 flex-wrap pt-1 text-xs">
                        <span className="text-[11px] bg-white border border-gray-200 rounded px-2 py-0.5 text-gray-600 flex items-center gap-1 shadow-2xs">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          {proj.sync_ticket_creation ? 'Creation Sync: Enabled' : 'Updates Only'}
                        </span>

                        <span className="text-[11px] bg-indigo-50 border border-indigo-200 text-indigo-800 rounded px-2 py-0.5 flex items-center gap-1 font-medium">
                          <Zap className="w-3 h-3 text-amber-500" />
                          Method: Hybrid (Webhooks + 60s Poller)
                        </span>

                        {proj.ones_issue_type && (
                          <span className="text-[11px] bg-purple-50 border border-purple-200 text-purple-800 rounded px-2 py-0.5 font-mono">
                            Type: {proj.ones_issue_type}
                          </span>
                        )}
                      </div>

                      {/* Click prompt banner */}
                      <div className="text-[11px] text-indigo-600 font-medium flex items-center gap-1 group-hover:text-indigo-800 transition-colors pt-0.5">
                        <Activity className="w-3.5 h-3.5 text-indigo-500" />
                        <span>Click card to inspect update methods &amp; last check timestamps</span>
                        <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity ml-auto" />
                      </div>
                    </div>

                    {/* Action Footer */}
                    <div className="pt-3 border-t border-gray-100 flex items-center justify-between gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedProjectId(proj.id);
                        }}
                        leftIcon={<Activity className="w-3.5 h-3.5 text-indigo-600" />}
                        className="text-xs h-7.5 px-3 flex-1 bg-indigo-50 hover:bg-indigo-100 border-indigo-200 text-indigo-900 font-medium"
                      >
                        Diagnostics &amp; Sync Status
                      </Button>

                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/projects/${proj.id}/fields`);
                        }}
                        leftIcon={<Sliders className="w-3.5 h-3.5 text-gray-600" />}
                        className="text-xs h-7.5 px-3 border-gray-200 text-gray-700 hover:bg-gray-50"
                      >
                        Field Mappings
                      </Button>

                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/logs?integration=${proj.id}`);
                        }}
                        leftIcon={<FileText className="w-3.5 h-3.5 text-gray-600" />}
                        className="text-xs h-7.5 px-3 border-gray-200 text-gray-700 hover:bg-gray-50"
                        title="View and filter tickets for this integration"
                      >
                        View Tickets
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Integration Diagnostics & Sync Status Modal ──────────────── */}
      <IntegrationStatusModal
        projectId={selectedProjectId}
        isOpen={selectedProjectId !== null}
        onClose={() => setSelectedProjectId(null)}
      />
    </div>
  );
}
