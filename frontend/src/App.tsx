/**
 * src/App.tsx
 * Root router configuration for SyncHub.
 *
 * Route tree:
 *   /                   → redirect to /dashboard
 *   /dashboard          → DashboardPage
 *   /projects           → ProjectsPage
 *   /projects/:id/fields→ FieldMapperPage
 *   /users              → UserMappingPage
 *   /logs               → SyncLogsPage
 *   /dlq                → DLQPage
 *   /settings           → SettingsPage
 *
 * All page routes are wrapped inside the Layout component (Sidebar + Header).
 * Pages are lazy-loaded with React.Suspense for code splitting.
 */

import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from '@/components/layout/Layout';

/* ── Lazy Page Imports ─────────────────────────────────────────────────── */

const DashboardPage   = lazy(() => import('@/pages/DashboardPage'));
const ConnectorsPage  = lazy(() => import('@/pages/ConnectorsPage'));
const ProjectsPage    = lazy(() => import('@/pages/ProjectsPage'));
const FieldMapperPage = lazy(() => import('@/pages/FieldMapperPage'));
const UserMappingPage = lazy(() => import('@/pages/UserMappingPage'));
const SyncLogsPage    = lazy(() => import('@/pages/SyncLogsPage'));
const DLQPage         = lazy(() => import('@/pages/DLQPage'));
const SettingsPage    = lazy(() => import('@/pages/SettingsPage'));

/* ── Page Loading Fallback ─────────────────────────────────────────────── */

const PageFallback: React.FC = () => (
  <div className="flex items-center justify-center h-64">
    <div className="flex flex-col items-center gap-3 text-gray-400">
      <div className="h-8 w-8 rounded-full border-2 border-brand-500 border-t-transparent animate-spin" />
      <span className="text-sm">Loading…</span>
    </div>
  </div>
);

/* ── App ───────────────────────────────────────────────────────────────── */

const App: React.FC = () => {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        {/* Redirect root to dashboard */}
        <Route index element={<Navigate to="/dashboard" replace />} />

        {/* Layout wrapper for all authenticated pages */}
        <Route element={<Layout />}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/connectors" element={<ConnectorsPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:id/fields" element={<FieldMapperPage />} />
          <Route path="/users" element={<UserMappingPage />} />
          <Route path="/logs" element={<SyncLogsPage />} />
          <Route path="/dlq" element={<DLQPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>

        {/* 404 fallback */}
        <Route
          path="*"
          element={
            <div className="flex items-center justify-center h-screen">
              <div className="text-center">
                <p className="text-6xl font-bold text-gray-200">404</p>
                <p className="mt-2 text-gray-500">Page not found.</p>
              </div>
            </div>
          }
        />
      </Routes>
    </Suspense>
  );
};

export default App;
