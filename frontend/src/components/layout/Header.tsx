/**
 * src/components/layout/Header.tsx
 * Top header bar for SyncHub.
 *
 * Clean, monotone enterprise header.
 * Shows:
 *   - Current page title (derived from pathname)
 *   - Refresh button and last sync timestamp
 */

import React from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { statsApi } from '@/lib/api';
import { timeAgo } from '@/lib/utils';

/* ── Route → Title Map ─────────────────────────────────────────────────── */

const TITLE_MAP: Record<string, string> = {
  '/dashboard':  'Dashboard',
  '/projects':   'Projects',
  '/users':      'User Mappings',
  '/logs':       'Ticket Monitor',
  '/dlq':        'Dead Letter Queue',
  '/settings':   'Settings',
};

function getPageTitle(pathname: string): string {
  if (pathname.startsWith('/projects/') && pathname.endsWith('/fields')) {
    return 'Field Mappings';
  }
  return TITLE_MAP[pathname] ?? 'SyncHub';
}

/* ── Header ────────────────────────────────────────────────────────────── */

interface HeaderProps {
  onesConnected?: boolean;
  jiraConnected?: boolean;
  dlqCount?: number;
}

export const Header: React.FC<HeaderProps> = () => {
  const location = useLocation();
  const title = getPageTitle(location.pathname);

  const { data: overview, isRefetching, refetch } = useQuery({
    queryKey: ['stats-overview'],
    queryFn: statsApi.getOverview,
    refetchInterval: 30_000,
  });

  const lastSync = overview?.last_sync_at;

  return (
    <header className="h-16 bg-white border-b border-zinc-200 px-6 flex items-center justify-between shrink-0 z-10">
      {/* Page title */}
      <h1 className="text-xl font-semibold text-zinc-900 tracking-tight">
        {title}
      </h1>

      {/* Right side: Monotone Last Sync & Refresh Action */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 text-xs font-medium text-zinc-600 bg-zinc-50 border border-zinc-200 px-3 py-1.5 rounded-lg shadow-xs">
          <button
            onClick={() => void refetch()}
            className="text-zinc-500 hover:text-zinc-900 transition-colors"
            title="Refresh synchronization telemetry"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefetching ? 'animate-spin' : ''}`}
            />
          </button>
          <span>
            {lastSync ? `Last sync: ${timeAgo(lastSync)}` : 'Engine Active'}
          </span>
        </div>
      </div>
    </header>
  );
};

export default Header;
