/**
 * src/components/layout/Layout.tsx
 * Root layout component for SyncHub.
 *
 * Structure:
 *   ToastProvider
 *   └── div.flex (full screen)
 *       ├── Sidebar (left, fixed width)
 *       └── div.flex-col (right, fills remaining)
 *           ├── Header
 *           └── main (scrollable page content via <Outlet />)
 *
 * Connection status is polled via the /config endpoint every 60s.
 * DLQ count is polled every 30s to keep sidebar badge and header bell fresh.
 */

import React from 'react';
import { Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';

import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { ToastProvider } from '@/components/ui/Toast';
import { configApi, dlqApi } from '@/lib/api';

/* ── Layout ────────────────────────────────────────────────────────────── */

const Layout: React.FC = () => {
  // Poll connection status
  const { data: config } = useQuery({
    queryKey: ['app-config'],
    queryFn: configApi.getConfig,
    refetchInterval: 60_000,
    retry: false,
  });

  // Poll DLQ count for badge
  const { data: dlqResult } = useQuery({
    queryKey: ['dlq-count'],
    queryFn: () => dlqApi.getDLQ({ resolved: false, page: 1, page_size: 1 }),
    refetchInterval: 30_000,
    retry: false,
  });

  const dlqCount = dlqResult?.meta?.total ?? 0;

  // Derive connection status from config presence (actual ping via Settings page)
  const onesConnected = !!config?.ones?.base_url;
  const jiraConnected = !!config?.jira?.domain;

  return (
    <ToastProvider>
      <div className="flex h-screen overflow-hidden bg-gray-50">
        {/* Sidebar */}
        <Sidebar dlqCount={dlqCount} />

        {/* Main area */}
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          <Header
            onesConnected={onesConnected}
            jiraConnected={jiraConnected}
            dlqCount={dlqCount}
          />

          {/* Page content */}
          <main className="flex-1 overflow-y-auto p-6">
            <Outlet />
          </main>
        </div>
      </div>
    </ToastProvider>
  );
};

export default Layout;
