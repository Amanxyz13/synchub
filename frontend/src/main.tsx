/**
 * src/main.tsx
 * React 18 application entry point for SyncHub.
 * Wraps the app with:
 *   - QueryClientProvider (TanStack Query v5) for data fetching and caching
 *   - BrowserRouter (React Router v6) for client-side routing
 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';

import App from './App';
import './index.css';

/* ── TanStack Query Client ─────────────────────────────────────────────── */

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,         // Data considered fresh for 30 seconds
      gcTime: 5 * 60_000,        // Garbage collect after 5 minutes
      retry: 2,                  // Retry failed requests twice
      refetchOnWindowFocus: true,
    },
    mutations: {
      retry: 0,
    },
  },
});

/* ── Render ────────────────────────────────────────────────────────────── */

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('[SyncHub] Root element #root not found in DOM.');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
