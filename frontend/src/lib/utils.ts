/**
 * src/lib/utils.ts
 * Shared utility helpers for SyncHub frontend.
 * Includes class merging, date formatting, status color mapping, and misc helpers.
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { SyncStatus, EventSource } from '@/types';

/* ── Class Name Merging ────────────────────────────────────────────────── */

/**
 * Combines clsx and tailwind-merge so conditional classes don't conflict.
 * Usage: cn('px-4', isActive && 'bg-brand-500', className)
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/* ── Date / Time Helpers ───────────────────────────────────────────────── */

/**
 * Format an ISO date string to a human-readable local datetime.
 * e.g. "20 Sep 2026, 14:35"
 */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * Format an ISO date string to date only.
 * e.g. "20 Sep 2026"
 */
export function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

/**
 * Return a human-readable "time ago" string.
 * e.g. "3 minutes ago", "2 hours ago", "just now"
 */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);

  if (seconds < 30) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDateOnly(iso);
}

/**
 * Format a duration in milliseconds to a readable string.
 * e.g. 1234 → "1.2s", 234 → "234ms"
 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/* ── Status / Badge Helpers ────────────────────────────────────────────── */

/**
 * Map a SyncStatus to Tailwind color classes for background + text.
 */
export function getStatusColor(status: SyncStatus): string {
  switch (status) {
    case SyncStatus.SUCCESS:
      return 'bg-emerald-100 text-emerald-800';
    case SyncStatus.FAILED:
      return 'bg-red-100 text-red-800';
    case SyncStatus.SKIPPED:
      return 'bg-yellow-100 text-yellow-800';
    case SyncStatus.DLQ:
      return 'bg-orange-100 text-orange-800';
    case SyncStatus.PARTIAL:
      return 'bg-blue-100 text-blue-800';
    default:
      return 'bg-gray-100 text-gray-700';
  }
}

/**
 * Map a SyncStatus to a badge variant string.
 */
export function getStatusBadgeVariant(
  status: SyncStatus,
): 'success' | 'error' | 'warning' | 'info' | 'default' {
  switch (status) {
    case SyncStatus.SUCCESS:
      return 'success';
    case SyncStatus.FAILED:
      return 'error';
    case SyncStatus.SKIPPED:
      return 'warning';
    case SyncStatus.DLQ:
      return 'warning';
    case SyncStatus.PARTIAL:
      return 'info';
    default:
      return 'default';
  }
}

/**
 * Map an EventSource to its display label and color classes.
 */
export function getSourceStyle(source: EventSource): {
  label: string;
  className: string;
} {
  switch (source) {
    case EventSource.ONES:
      return { label: 'ONES', className: 'platform-ones' };
    case EventSource.JIRA:
      return { label: 'Jira', className: 'platform-jira' };
    case EventSource.POLL:
      return {
        label: 'Poll',
        className: 'bg-gray-100 text-gray-700 border border-gray-200',
      };
    case EventSource.MANUAL:
      return {
        label: 'Manual',
        className: 'bg-brand-100 text-brand-700 border border-brand-200',
      };
    default:
      return { label: String(source), className: '' };
  }
}

/* ── String Helpers ────────────────────────────────────────────────────── */

/**
 * Truncate a string to maxLength characters, appending ellipsis if needed.
 */
export function truncate(str: string | null | undefined, maxLength = 40): string {
  if (!str) return '';
  if (str.length <= maxLength) return str;
  return `${str.slice(0, maxLength - 3)}...`;
}

/**
 * Format a byte count into a human-readable string.
 * e.g. 1048576 → "1.0 MB"
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

/**
 * Generate a short UUID-like request ID for tracing.
 */
export function generateRequestId(): string {
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Capitalize the first letter of a string.
 */
export function capitalize(str: string): string {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Format a direction enum value to a readable arrow string.
 */
export function formatDirection(direction: string): string {
  switch (direction) {
    case 'ones_to_jira':
      return 'ONES → Jira';
    case 'jira_to_ones':
      return 'Jira → ONES';
    case 'bidirectional':
      return 'ONES ↔ Jira';
    default:
      return direction;
  }
}

/**
 * Pretty-print JSON for display in the JSON viewer.
 */
export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
