/**
 * frontend/src/pages/SyncLogsPage.tsx
 * --------------------------------------
 * Ticket Creation & Update Request Monitor
 *
 * Split into 3 primary sections: Success / Pending / Failed (plus an All stream).
 *
 * Requirements fulfilled:
 *   1. Monitor all ticket creation / update requests.
 *   2. Split in 3 sections: Success, Pending, Failed.
 *   3. Option to retry requests (per-row retry and batch Retry All Failed).
 *   4. Ticket Summary / Title displayed prominently.
 *   5. Ticket ID from ONES side & Jira side with copy-to-clipboard.
 *   6. Latest update timestamp (relative "time ago" + absolute date tooltip).
 *   7. Prominent failure summary explaining why it failed for any failed requests.
 */

import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  AlertCircle,
  RotateCcw,
  RefreshCw,
  Search,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  ArrowRight,
  ShieldCheck,
  Layers,
  Loader2,
  Info,
  Radio,
  GitMerge,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { formatDate, timeAgo, formatDuration, cn } from '@/lib/utils';
import type { SyncLog, ProjectPair } from '@/types';

type SectionTab = 'success' | 'pending' | 'failed' | 'all';

export default function SyncLogsPage() {
  const queryClient = useQueryClient();
  const { success: toastSuccess, error: toastError, info: toastInfo } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  // Active integration filter from URL or state
  const initialPair = searchParams.get('integration') || searchParams.get('pair');
  const [selectedPairId, setSelectedPairId] = useState<number | null>(
    initialPair ? Number(initialPair) : null,
  );

  // Active section tab: 'success' | 'pending' | 'failed' | 'all'
  const initialSection = (searchParams.get('section') || searchParams.get('status') || searchParams.get('tab')) as SectionTab | null;
  const [activeSection, setActiveSection] = useState<SectionTab>(
    initialSection && ['success', 'pending', 'failed', 'all'].includes(initialSection) ? initialSection : 'all',
  );
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [retryingIds, setRetryingIds] = useState<Record<number, boolean>>({});

  const perPage = 20;

  // 0. Fetch Available Active Integrations (Project Pairs)
  const { data: projectsData } = useQuery({
    queryKey: ['projects'],
    queryFn: api.projects.getAll,
  });
  const projectPairs: ProjectPair[] = projectsData?.data || [];

  // Sync selectedPairId and activeSection when searchParams changes
  useEffect(() => {
    const pairParam = searchParams.get('integration') || searchParams.get('pair');
    if (pairParam) {
      setSelectedPairId(Number(pairParam));
    }
    const sec = (searchParams.get('section') || searchParams.get('status') || searchParams.get('tab')) as SectionTab | null;
    if (sec && ['success', 'pending', 'failed', 'all'].includes(sec)) {
      setActiveSection(sec);
    }
  }, [searchParams]);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Copy helper with visual feedback
  const handleCopy = (text: string, key: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  // 1. Fetch Summary Counts (All, Success, Pending, Failed)
  const { data: summaryData, refetch: refetchSummary } = useQuery({
    queryKey: ['sync-logs-summary', selectedPairId],
    queryFn: async () => {
      const res = await api.syncLogs.getSummary(
        selectedPairId ? { project_pair_id: selectedPairId } : undefined,
      );
      return res?.data || { all: 0, success: 0, pending: 0, failed: 0, skipped: 0 };
    },
    refetchInterval: autoRefresh ? 10000 : false,
  });

  const counts = summaryData || { all: 0, success: 0, pending: 0, failed: 0, skipped: 0 };

  // 2. Fetch Filtered Logs List
  const {
    data: logsResponse,
    isLoading,
    isFetching,
    refetch: refetchLogs,
  } = useQuery({
    queryKey: ['sync-logs-list', activeSection, sourceFilter, debouncedSearch, selectedPairId, page],
    queryFn: async () => {
      return await api.syncLogs.getAll({
        page,
        per_page: perPage,
        status: activeSection === 'all' ? undefined : activeSection,
        source: sourceFilter === 'all' ? undefined : sourceFilter,
        search: debouncedSearch.trim() || undefined,
        project_pair_id: selectedPairId || undefined,
      });
    },
    refetchInterval: autoRefresh ? 10000 : false,
    placeholderData: (prev) => prev,
  });

  const logs: SyncLog[] = logsResponse?.data || [];
  const total = logsResponse?.meta?.total || 0;
  const totalPages = Math.ceil(total / perPage) || 1;

  // Refresh both summary and logs
  const handleManualRefresh = () => {
    refetchSummary();
    refetchLogs();
    toastInfo('Refreshed', 'Ticket request stream updated.');
  };

  // 3. Retry Mutation (Single Ticket Request)
  const retryMutation = useMutation({
    mutationFn: async (logId: number) => {
      setRetryingIds((prev) => ({ ...prev, [logId]: true }));
      return await api.syncLogs.retry(logId);
    },
    onSuccess: (_data, logId) => {
      toastSuccess('Retry Completed', `Ticket request #${logId} was re-processed successfully.`);
      queryClient.invalidateQueries({ queryKey: ['sync-logs-summary'] });
      queryClient.invalidateQueries({ queryKey: ['sync-logs-list'] });
    },
    onError: (err: any, logId) => {
      toastError('Retry Failed', err.message || `Unable to re-process request #${logId}.`);
      queryClient.invalidateQueries({ queryKey: ['sync-logs-summary'] });
      queryClient.invalidateQueries({ queryKey: ['sync-logs-list'] });
    },
    onSettled: (_data, _err, logId) => {
      setRetryingIds((prev) => {
        const next = { ...prev };
        delete next[logId];
        return next;
      });
    },
  });

  // 4. Retry All Failed Mutation
  const retryAllFailedMutation = useMutation({
    mutationFn: async () => {
      return await api.syncLogs.retryAllFailed();
    },
    onSuccess: (res: any) => {
      toastSuccess(
        'Batch Retry Complete',
        res?.message || `Retried ${res?.retried || 0} failed requests.`,
      );
      queryClient.invalidateQueries({ queryKey: ['sync-logs-summary'] });
      queryClient.invalidateQueries({ queryKey: ['sync-logs-list'] });
    },
    onError: (err: any) => {
      toastError('Batch Retry Failed', err.message || 'Error executing batch retry.');
    },
  });

  // 5. Polling Mutation (Trigger ONES & Jira poll)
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
        'Polling Scan Complete',
        `Scanned: ${onesFound} ONES issue(s), ${jiraFound} Jira issue(s). Synced/verified: ${onesCount + jiraCount}.`,
      );
      queryClient.invalidateQueries({ queryKey: ['sync-logs-summary'] });
      queryClient.invalidateQueries({ queryKey: ['sync-logs-list'] });
    },
    onError: (err: any) => {
      toastError('Polling Failed', err.message || 'Error occurred while polling systems.');
    },
  });

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* ── Top Header ──────────────────────────────────────────────────────── */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-gray-900 tracking-tight">
              Ticket Monitor
            </h1>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-brand-50 text-brand-700 border border-brand-200">
              Live Hub
            </span>
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Real-time tracking of all ticket creation and update requests between ONES and Jira
          </p>
        </div>

        {/* Header Controls */}
        <div className="flex items-center gap-3">
          {/* Auto Refresh Toggle */}
          <button
            onClick={() => setAutoRefresh(!autoRefresh)}
            className={cn(
              'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
              autoRefresh
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50',
            )}
            title="Auto-refresh periodically every 10 seconds"
          >
            <span
              className={cn(
                'w-2 h-2 rounded-full',
                autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-gray-400',
              )}
            />
            Auto-refresh {autoRefresh ? 'ON (10s)' : 'PAUSED'}
          </button>

          {/* Trigger Polling Button */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => pollMutation.mutate()}
            loading={pollMutation.isPending}
            leftIcon={<Radio className={cn('w-3.5 h-3.5 text-brand-600', pollMutation.isPending && 'animate-spin')} />}
            title="Trigger active polling scan across ONES and Jira"
          >
            Poll Now
          </Button>

          {/* Manual Refresh */}
          <Button
            variant="secondary"
            size="sm"
            onClick={handleManualRefresh}
            loading={isFetching && !isLoading}
            leftIcon={<RefreshCw className={cn('w-3.5 h-3.5', isFetching && 'animate-spin')} />}
          >
            Refresh
          </Button>

          {/* Retry All Failed Button */}
          {counts.failed > 0 && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => retryAllFailedMutation.mutate()}
              loading={retryAllFailedMutation.isPending}
              leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
            >
              Retry All Failed ({counts.failed})
            </Button>
          )}
        </div>
      </div>

      {/* ── 3 Status Metric Overview Cards ───────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Metric */}
        <Card
          hoverable
          onClick={() => { setActiveSection('all'); setPage(1); }}
          className={cn(
            'border-2 transition-all cursor-pointer',
            activeSection === 'all'
              ? 'border-brand-500 ring-2 ring-brand-100 bg-brand-50/20'
              : 'border-gray-200 hover:border-gray-300',
          )}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                Total Requests
              </p>
              <p className="text-2xl font-bold text-gray-900 mt-1">{counts.all}</p>
              <p className="text-xs text-gray-400 mt-0.5">All tracked sync attempts</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-gray-100 flex items-center justify-center text-gray-600">
              <Layers className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        {/* Section 1: Success */}
        <Card
          hoverable
          onClick={() => { setActiveSection('success'); setPage(1); }}
          className={cn(
            'border-2 transition-all cursor-pointer',
            activeSection === 'success'
              ? 'border-emerald-500 ring-2 ring-emerald-100 bg-emerald-50/30'
              : 'border-gray-200 hover:border-emerald-200',
          )}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
                Success Section
              </p>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-bold text-emerald-800">{counts.success}</span>
                {counts.all > 0 && (
                  <span className="text-xs font-medium text-emerald-600">
                    ({Math.round((counts.success / counts.all) * 100)}%)
                  </span>
                )}
              </div>
              <p className="text-xs text-emerald-600 mt-0.5">Completed with no errors</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-600">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        {/* Section 2: Pending */}
        <Card
          hoverable
          onClick={() => { setActiveSection('pending'); setPage(1); }}
          className={cn(
            'border-2 transition-all cursor-pointer',
            activeSection === 'pending'
              ? 'border-amber-500 ring-2 ring-amber-100 bg-amber-50/30'
              : 'border-gray-200 hover:border-amber-200',
          )}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-amber-700 uppercase tracking-wider">
                Pending Section
              </p>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-bold text-amber-800">{counts.pending}</span>
                {counts.pending > 0 && (
                  <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-200 text-amber-900 animate-pulse">
                    ACTIVE
                  </span>
                )}
              </div>
              <p className="text-xs text-amber-600 mt-0.5">In-flight / queued requests</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center text-amber-600">
              <Clock className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        {/* Section 3: Failed */}
        <Card
          hoverable
          onClick={() => { setActiveSection('failed'); setPage(1); }}
          className={cn(
            'border-2 transition-all cursor-pointer',
            activeSection === 'failed'
              ? 'border-red-500 ring-2 ring-red-100 bg-red-50/30'
              : 'border-gray-200 hover:border-red-200',
          )}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-red-700 uppercase tracking-wider">
                Failed Section
              </p>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-bold text-red-800">{counts.failed}</span>
                {counts.failed > 0 && (
                  <span className="text-xs font-medium text-red-600">Action needed</span>
                )}
              </div>
              <p className="text-xs text-red-600 mt-0.5">Failed sync attempts with errors</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-red-100 flex items-center justify-center text-red-600">
              <AlertCircle className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ── Section Navigation Tabs (Success / Pending / Failed / All) ──────── */}
      <div className="border-b border-gray-200">
        <nav className="flex space-x-2" aria-label="Sections">
          {/* Success Tab */}
          <button
            onClick={() => { setActiveSection('success'); setPage(1); }}
            className={cn(
              'group inline-flex items-center gap-2 py-3 px-4 border-b-2 font-medium text-sm transition-all',
              activeSection === 'success'
                ? 'border-emerald-600 text-emerald-700 font-semibold bg-emerald-50/50 rounded-t-lg'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300',
            )}
          >
            <CheckCircle2 className={cn('w-4 h-4', activeSection === 'success' ? 'text-emerald-600' : 'text-gray-400')} />
            <span>Success</span>
            <span
              className={cn(
                'ml-1 px-2 py-0.5 text-xs rounded-full font-semibold',
                activeSection === 'success'
                  ? 'bg-emerald-200 text-emerald-900'
                  : 'bg-gray-100 text-gray-600 group-hover:bg-gray-200',
              )}
            >
              {counts.success}
            </span>
          </button>

          {/* Pending Tab */}
          <button
            onClick={() => { setActiveSection('pending'); setPage(1); }}
            className={cn(
              'group inline-flex items-center gap-2 py-3 px-4 border-b-2 font-medium text-sm transition-all',
              activeSection === 'pending'
                ? 'border-amber-600 text-amber-700 font-semibold bg-amber-50/50 rounded-t-lg'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300',
            )}
          >
            <Clock className={cn('w-4 h-4', activeSection === 'pending' ? 'text-amber-600' : 'text-gray-400')} />
            <span>Pending</span>
            <span
              className={cn(
                'ml-1 px-2 py-0.5 text-xs rounded-full font-semibold',
                activeSection === 'pending'
                  ? 'bg-amber-200 text-amber-900'
                  : 'bg-gray-100 text-gray-600 group-hover:bg-gray-200',
              )}
            >
              {counts.pending}
            </span>
          </button>

          {/* Failed Tab */}
          <button
            onClick={() => { setActiveSection('failed'); setPage(1); }}
            className={cn(
              'group inline-flex items-center gap-2 py-3 px-4 border-b-2 font-medium text-sm transition-all',
              activeSection === 'failed'
                ? 'border-red-600 text-red-700 font-semibold bg-red-50/50 rounded-t-lg'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300',
            )}
          >
            <AlertCircle className={cn('w-4 h-4', activeSection === 'failed' ? 'text-red-600' : 'text-gray-400')} />
            <span>Failed</span>
            <span
              className={cn(
                'ml-1 px-2 py-0.5 text-xs rounded-full font-semibold',
                activeSection === 'failed'
                  ? 'bg-red-200 text-red-900'
                  : 'bg-red-50 text-red-700 group-hover:bg-red-100',
              )}
            >
              {counts.failed}
            </span>
          </button>

          {/* All Tab */}
          <button
            onClick={() => { setActiveSection('all'); setPage(1); }}
            className={cn(
              'group inline-flex items-center gap-2 py-3 px-4 border-b-2 font-medium text-sm transition-all',
              activeSection === 'all'
                ? 'border-brand-600 text-brand-700 font-semibold bg-brand-50/50 rounded-t-lg'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300',
            )}
          >
            <Layers className={cn('w-4 h-4', activeSection === 'all' ? 'text-brand-600' : 'text-gray-400')} />
            <span>All Requests</span>
            <span
              className={cn(
                'ml-1 px-2 py-0.5 text-xs rounded-full font-semibold',
                activeSection === 'all'
                  ? 'bg-brand-200 text-brand-900'
                  : 'bg-gray-100 text-gray-600 group-hover:bg-gray-200',
              )}
            >
              {counts.all}
            </span>
          </button>
        </nav>
      </div>

      {/* ── Search & Filter Controls ────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            placeholder="Search by ticket summary, ONES ID, Jira key, or error..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-8 py-1.5 text-sm rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-gray-400"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400 hover:text-gray-600"
            >
              ✕
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          {/* Active Integration Filter */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-gray-500 flex items-center gap-1">
              <GitMerge className="w-3.5 h-3.5 text-gray-400" />
              Integration:
            </span>
            <select
              value={selectedPairId ?? 'all'}
              onChange={(e) => {
                const val = e.target.value === 'all' ? null : Number(e.target.value);
                setSelectedPairId(val);
                setPage(1);
                if (val) {
                  setSearchParams({ integration: String(val) });
                } else {
                  setSearchParams({});
                }
              }}
              className={cn(
                "text-xs font-medium border rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-brand-500 max-w-[240px] truncate",
                selectedPairId
                  ? "border-brand-500 bg-brand-50/40 text-brand-900 font-semibold"
                  : "border-gray-200 bg-white text-gray-700"
              )}
            >
              <option value="all">All Integrations ({projectPairs.length})</option>
              {projectPairs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.ones_project_name || 'ONES'} ↔ {p.jira_project_key} ({p.enabled ? 'Active' : 'Paused'})
                </option>
              ))}
            </select>
          </div>

          {/* Source Filter */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-gray-500">Source:</span>
            <select
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPage(1);
              }}
              className="text-xs font-medium border border-gray-200 rounded-lg px-2.5 py-1.5 bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
            >
              <option value="all">All Sources</option>
              <option value="ones">ONES (ONES → Jira)</option>
              <option value="jira">Jira (Jira → ONES)</option>
              <option value="poll">Poll Worker</option>
            </select>
          </div>

          {/* Reset Filters button if active */}
          {(selectedPairId !== null || sourceFilter !== 'all' || debouncedSearch) && (
            <button
              onClick={() => {
                setSelectedPairId(null);
                setSourceFilter('all');
                setSearchQuery('');
                setSearchParams({});
                setPage(1);
              }}
              className="text-xs text-brand-600 hover:text-brand-800 font-medium underline"
            >
              Reset filters
            </button>
          )}

          <div className="text-xs text-gray-500 pl-2 border-l border-gray-200">
            Showing <strong className="text-gray-900">{logs.length}</strong> of{' '}
            <strong className="text-gray-900">{total}</strong>
          </div>
        </div>
      </div>

      {/* ── Requests List Card ──────────────────────────────────────────────── */}
      <Card className="overflow-hidden border border-gray-200 shadow-card">
        <CardContent className="p-0">
          {isLoading ? (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-gray-400">
              <Loader2 className="w-8 h-8 animate-spin text-brand-600" />
              <p className="text-sm font-medium">Loading ticket requests stream...</p>
            </div>
          ) : logs.length === 0 ? (
            <div className="py-20 px-4 text-center">
              {activeSection === 'failed' ? (
                <div className="flex flex-col items-center gap-2 max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 mb-1">
                    <ShieldCheck className="w-7 h-7" />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900">No Failed Requests</h3>
                  <p className="text-xs text-gray-500">
                    All ticket synchronization requests have been executed smoothly without errors.
                  </p>
                </div>
              ) : activeSection === 'pending' ? (
                <div className="flex flex-col items-center gap-2 max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center text-amber-600 mb-1">
                    <Clock className="w-7 h-7" />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900">No Pending Requests</h3>
                  <p className="text-xs text-gray-500">
                    The synchronization queue is currently empty. Incoming events will display here in real-time.
                  </p>
                </div>
              ) : activeSection === 'success' ? (
                <div className="flex flex-col items-center gap-2 max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 mb-1">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900">No Success Records</h3>
                  <p className="text-xs text-gray-500">
                    No successful ticket synchronization events have been recorded yet.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 mb-1">
                    <Layers className="w-7 h-7" />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900">No Requests Found</h3>
                  <p className="text-xs text-gray-500">
                    No ticket creation or update requests matched your current search filters.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {logs.map((log) => {
                const isExpanded = expandedId === log.id;
                const isRetrying = !!retryingIds[log.id];
                const isFailed = log.status === 'failed';
                const isPending = log.status === 'pending';
                const isSuccess = log.status === 'success';

                const latestTimestamp = log.updated_at || log.created_at;

                return (
                  <div
                    key={log.id}
                    className={cn(
                      'transition-colors',
                      isFailed && 'bg-red-50/20 hover:bg-red-50/40',
                      isPending && 'bg-amber-50/20 hover:bg-amber-50/40',
                      !isFailed && !isPending && 'hover:bg-gray-50/80',
                    )}
                  >
                    {/* Main Row */}
                    <div
                      className="p-4 flex flex-col md:flex-row md:items-center gap-3 cursor-pointer"
                      onClick={() => setExpandedId(isExpanded ? null : log.id)}
                    >
                      {/* Expand / Collapse Icon */}
                      <button
                        className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"
                        title={isExpanded ? 'Collapse details' : 'Expand details'}
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-brand-600" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </button>

                      {/* Status Badge */}
                      <div className="shrink-0 w-28">
                        {isSuccess && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            Success
                          </span>
                        )}
                        {isPending && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                            <Loader2 className="w-3.5 h-3.5 text-amber-600 animate-spin" />
                            Pending
                          </span>
                        )}
                        {isFailed && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-100 text-red-800 border border-red-200">
                            <AlertCircle className="w-3.5 h-3.5 text-red-600" />
                            Failed
                          </span>
                        )}
                        {!isSuccess && !isPending && !isFailed && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200">
                            <Info className="w-3.5 h-3.5 text-gray-500" />
                            {log.status}
                          </span>
                        )}
                      </div>

                      {/* Ticket Summary & Event Type */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          {/* Summary / Title */}
                          <span className="text-sm font-semibold text-gray-900 truncate">
                            {log.summary || 'Ticket Sync Request'}
                          </span>

                          {/* Event Type Pill */}
                          <span
                            className={cn(
                              'text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wide',
                              log.event_type === 'created' || log.event_type === 'create'
                                ? 'bg-sky-100 text-sky-800 border border-sky-200'
                                : 'bg-purple-100 text-purple-800 border border-purple-200',
                            )}
                          >
                            {log.event_type || 'Update'}
                          </span>

                          {/* Direction Indicator */}
                          <span className="inline-flex items-center gap-1 text-[11px] text-gray-500 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                            {log.source === 'ones' ? (
                              <>
                                <strong className="text-purple-700">ONES</strong>
                                <ArrowRight className="w-3 h-3 text-gray-400" />
                                <strong className="text-sky-700">Jira</strong>
                              </>
                            ) : log.source === 'jira' ? (
                              <>
                                <strong className="text-sky-700">Jira</strong>
                                <ArrowRight className="w-3 h-3 text-gray-400" />
                                <strong className="text-purple-700">ONES</strong>
                              </>
                            ) : (
                              <span>{log.source}</span>
                            )}
                          </span>

                          {/* Active Integration Badge */}
                          {(log as any).project_pair && (
                            <span
                              onClick={(e) => {
                                e.stopPropagation();
                                const pairId = (log as any).project_pair.id;
                                setSelectedPairId(pairId);
                                setSearchParams({ integration: String(pairId) });
                                setPage(1);
                              }}
                              className="inline-flex items-center gap-1 text-[10px] font-semibold text-zinc-700 bg-zinc-100 hover:bg-zinc-200 px-2 py-0.5 rounded border border-zinc-200 transition-colors"
                              title="Filter by this integration"
                            >
                              <GitMerge className="w-2.5 h-2.5 text-zinc-500" />
                              {(log as any).project_pair.ones_project_name} ↔ {(log as any).project_pair.jira_project_key}
                            </span>
                          )}

                          {log.retry_count && log.retry_count > 0 ? (
                            <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                              Retry #{log.retry_count}
                            </span>
                          ) : null}
                        </div>

                        {/* Inline failure reason summary snippet if failed */}
                        {isFailed && log.error_message && (
                          <div className="mt-1 flex items-center gap-1.5 text-xs font-medium text-red-600 bg-red-50/80 px-2 py-1 rounded border border-red-200/60 max-w-2xl truncate">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-500" />
                            <span className="font-semibold shrink-0">Failure:</span>
                            <span className="truncate">{log.error_message}</span>
                          </div>
                        )}
                      </div>

                      {/* Ticket IDs (ONES & Jira) */}
                      <div className="flex items-center gap-2 shrink-0">
                        {/* ONES Ticket ID */}
                        <div
                          className="group relative flex items-center gap-1 px-2.5 py-1 bg-purple-50 hover:bg-purple-100 border border-purple-200 rounded-md transition-colors"
                          onClick={(e) =>
                            log.ones_id && handleCopy(log.ones_id, `ones-${log.id}`, e)
                          }
                          title="Click to copy ONES Ticket ID"
                        >
                          <span className="text-[10px] font-bold text-purple-600 uppercase">ONES</span>
                          <span className="font-mono text-xs font-semibold text-purple-900">
                            {log.ones_id ? log.ones_id.substring(0, 10) + '…' : '—'}
                          </span>
                          {log.ones_id && (
                            <span className="text-purple-400 group-hover:text-purple-700">
                              {copiedKey === `ones-${log.id}` ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </span>
                          )}
                        </div>

                        <span className="text-gray-300">↔</span>

                        {/* Jira Ticket Key */}
                        <div
                          className="group relative flex items-center gap-1 px-2.5 py-1 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md transition-colors"
                          onClick={(e) =>
                            log.jira_key && handleCopy(log.jira_key, `jira-${log.id}`, e)
                          }
                          title="Click to copy Jira Key"
                        >
                          <span className="text-[10px] font-bold text-sky-600 uppercase">JIRA</span>
                          <span className="font-mono text-xs font-semibold text-sky-900">
                            {log.jira_key || '—'}
                          </span>
                          {log.jira_key && (
                            <span className="text-sky-400 group-hover:text-sky-700">
                              {copiedKey === `jira-${log.id}` ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Latest Update Timestamp */}
                      <div className="shrink-0 text-right w-36">
                        <p className="text-xs font-semibold text-gray-800">
                          {timeAgo(latestTimestamp)}
                        </p>
                        <p className="text-[11px] text-gray-400 truncate" title={formatDate(latestTimestamp)}>
                          {formatDate(latestTimestamp)}
                        </p>
                      </div>

                      {/* Actions: Retry Button */}
                      <div className="shrink-0 flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <Button
                          variant={isFailed ? 'destructive' : 'secondary'}
                          size="sm"
                          onClick={() => retryMutation.mutate(log.id)}
                          loading={isRetrying}
                          disabled={isRetrying}
                          leftIcon={<RotateCcw className={cn('w-3 h-3', isRetrying && 'animate-spin')} />}
                          className="h-7 text-xs px-2.5"
                        >
                          Retry
                        </Button>
                      </div>
                    </div>

                    {/* ── Expanded Detail Drawer ────────────────────────────── */}
                    {isExpanded && (
                      <div className="px-6 py-4 bg-gray-50/80 border-t border-gray-100 text-xs space-y-4">
                        {/* 1. Prominent Failure Summary Banner (If Failed) */}
                        {isFailed && (
                          <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-red-900 shadow-xs">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-2.5">
                                <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                                <div>
                                  <h4 className="font-bold text-sm text-red-900">
                                    Failure Reason & Diagnostics
                                  </h4>
                                  <p className="mt-1 font-mono text-xs bg-white/70 p-2 rounded border border-red-200 text-red-800 select-all">
                                    {log.error_message || 'Unknown execution error occurred during ticket processing.'}
                                  </p>
                                  <p className="mt-2 text-xs text-red-700">
                                    Tip: Inspect project field requirements or authentication permissions, then click
                                    Retry to replay the synchronization.
                                  </p>
                                </div>
                              </div>

                              <Button
                                variant="destructive"
                                size="sm"
                                onClick={() => retryMutation.mutate(log.id)}
                                loading={isRetrying}
                                leftIcon={<RotateCcw className="w-3 h-3" />}
                                className="shrink-0"
                              >
                                Retry Request Now
                              </Button>
                            </div>
                          </div>
                        )}

                        {/* 2. Full Ticket Meta Details */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 p-3 bg-white rounded-lg border border-gray-200">
                          <div>
                            <span className="text-[11px] font-medium text-gray-400 uppercase">ONES ID (UUID)</span>
                            <p className="font-mono text-xs font-semibold text-purple-900 mt-0.5 break-all">
                              {log.ones_id || 'Not assigned'}
                            </p>
                          </div>
                          <div>
                            <span className="text-[11px] font-medium text-gray-400 uppercase">Jira Issue Key</span>
                            <p className="font-mono text-xs font-semibold text-sky-900 mt-0.5">
                              {log.jira_key || 'Not assigned'}
                            </p>
                          </div>
                          <div>
                            <span className="text-[11px] font-medium text-gray-400 uppercase">Duration</span>
                            <p className="text-xs font-semibold text-gray-800 mt-0.5">
                              {formatDuration(log.duration_ms)}
                            </p>
                          </div>
                          <div>
                            <span className="text-[11px] font-medium text-gray-400 uppercase">Event ID / Trace</span>
                            <p className="font-mono text-xs text-gray-500 mt-0.5 truncate" title={log.event_id}>
                              {log.event_id}
                            </p>
                          </div>
                        </div>

                        {/* 3. Field Sync Breakdown */}
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                          {/* Synced Fields */}
                          <div className="p-3 bg-white rounded-lg border border-gray-200">
                            <div className="flex items-center justify-between mb-2">
                              <span className="font-semibold text-emerald-800 flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                Synced Fields ({(log.fields_synced || []).length})
                              </span>
                            </div>
                            {(log.fields_synced || []).length === 0 ? (
                              <p className="text-gray-400 italic">No fields written</p>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {(log.fields_synced || []).map((f: string) => (
                                  <span
                                    key={f}
                                    className="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded font-mono text-[11px]"
                                  >
                                    {f}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Skipped Fields */}
                          <div className="p-3 bg-white rounded-lg border border-gray-200">
                            <div className="flex items-center justify-between mb-2">
                              <span className="font-semibold text-amber-800 flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-amber-600" />
                                Skipped Fields ({(log.fields_skipped || []).length})
                              </span>
                            </div>
                            {(log.fields_skipped || []).length === 0 ? (
                              <p className="text-gray-400 italic">None skipped</p>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {(log.fields_skipped || []).map((f: string) => (
                                  <span
                                    key={f}
                                    className="px-2 py-0.5 bg-amber-50 text-amber-800 border border-amber-200 rounded font-mono text-[11px]"
                                  >
                                    {f}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Ignored / Conflicts */}
                          <div className="p-3 bg-white rounded-lg border border-gray-200">
                            <div className="flex items-center justify-between mb-2">
                              <span className="font-semibold text-gray-700 flex items-center gap-1.5">
                                <Info className="w-3.5 h-3.5 text-gray-500" />
                                Conflict Ignored ({(log.fields_ignored || []).length})
                              </span>
                            </div>
                            {(log.fields_ignored || []).length === 0 ? (
                              <p className="text-gray-400 italic">None (No conflicts)</p>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {(log.fields_ignored || []).map((f: string) => (
                                  <span
                                    key={f}
                                    className="px-2 py-0.5 bg-gray-100 text-gray-700 border border-gray-200 rounded font-mono text-[11px]"
                                    title="Ignored: ONES-wins conflict resolution rule"
                                  >
                                    {f} (ONES wins)
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* 4. Event Raw Payload (Collapsible) */}
                        {log.payload && (
                          <details className="group border border-gray-200 rounded-lg bg-white overflow-hidden">
                            <summary className="px-3 py-2 cursor-pointer font-semibold text-gray-700 hover:bg-gray-50 flex items-center justify-between">
                              <span>Raw Event Payload Snapshot</span>
                              <span className="text-[10px] text-gray-400 group-open:hidden">Click to expand</span>
                            </summary>
                            <pre className="p-3 bg-gray-900 text-gray-100 text-[11px] overflow-x-auto max-h-56 leading-relaxed">
                              {JSON.stringify(log.payload, null, 2)}
                            </pre>
                          </details>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Pagination ──────────────────────────────────────────────────────── */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between px-2 pt-2">
          <p className="text-xs text-gray-500">
            Page <strong className="text-gray-900">{page}</strong> of{' '}
            <strong className="text-gray-900">{totalPages}</strong>
          </p>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
            >
              Previous
            </Button>

            <span className="text-xs font-semibold px-2 text-gray-700">
              {page} / {totalPages}
            </span>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
