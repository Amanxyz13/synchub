/**
 * src/components/layout/Sidebar.tsx
 * Left navigation sidebar for SyncHub.
 *
 * Features:
 *   - Brand logo at top ("SyncHub" with dual-arrow icon)
 *   - Navigation links with Lucide icons
 *   - Active link highlighting via React Router useMatch
 *   - Collapsible on mobile (toggle with hamburger)
 */

import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Plug,
  GitMerge,
  FileText,
  AlertCircle,
  Settings,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { cn } from '@/lib/utils';

/* ── Nav Item Definition ───────────────────────────────────────────────── */

interface NavItem {
  label: string;
  to: string;
  icon: React.ElementType;
  badge?: number;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard',        to: '/dashboard',  icon: LayoutDashboard },
  { label: 'Connectors',       to: '/connectors', icon: Plug },
  { label: 'Connector Bridge', to: '/projects',   icon: GitMerge },
  { label: 'Ticket Monitor',   to: '/logs',       icon: FileText },
  { label: 'Dead Letter Queue',to: '/dlq',        icon: AlertCircle },
  { label: 'Settings',         to: '/settings',   icon: Settings },
];

/* ── Component ─────────────────────────────────────────────────────────── */

interface SidebarProps {
  dlqCount?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({ dlqCount = 0 }) => {
  const [collapsed, setCollapsed] = useState(false);
  const location = useLocation();

  return (
    <aside
      className={cn(
        'flex flex-col h-screen bg-white border-r border-gray-200 transition-all duration-300 shrink-0',
        collapsed ? 'w-16' : 'w-60',
      )}
    >
      {/* ── Logo ─────────────────────────────────────────────────────── */}
      <div
        className={cn(
          'flex items-center gap-3 px-4 py-5 border-b border-gray-100',
          collapsed && 'justify-center px-2',
        )}
      >
        {/* Icon mark */}
        <div className="flex items-center justify-center h-9 w-9 rounded-xl gradient-brand text-white shrink-0">
          <ArrowLeftRight className="h-5 w-5" />
        </div>
        {!collapsed && (
          <div>
            <span className="text-lg font-bold text-gray-900 leading-none">SyncHub</span>
            <p className="text-[10px] text-gray-400 mt-0.5 font-medium tracking-wide uppercase">
              Multi-Repo Sync
            </p>
          </div>
        )}
      </div>

      {/* ── Navigation ───────────────────────────────────────────────── */}
      <nav className="flex-1 px-2 py-3 space-y-0.5 overflow-y-auto">
        {NAV_ITEMS.map(({ label, to, icon: Icon, badge }) => {
          // Determine if this nav item is active
          const isActive =
            to === '/dashboard'
              ? location.pathname === '/dashboard' || location.pathname === '/'
              : location.pathname.startsWith(to);

          const itemBadge = label === 'Dead Letter Queue' ? dlqCount : badge;

          return (
            <NavLink
              key={to}
              to={to}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium',
                'transition-colors duration-100',
                isActive
                  ? 'bg-brand-50 text-brand-700'
                  : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900',
                collapsed && 'justify-center px-2',
              )}
              title={collapsed ? label : undefined}
            >
              <Icon
                className={cn(
                  'h-4.5 w-4.5 shrink-0',
                  isActive ? 'text-brand-600' : 'text-gray-400',
                )}
                size={18}
              />
              {!collapsed && (
                <span className="flex-1 truncate">{label}</span>
              )}
              {!collapsed && itemBadge != null && itemBadge > 0 && (
                <span className="ml-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">
                  {itemBadge > 99 ? '99+' : itemBadge}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>

      {/* ── Collapse toggle ───────────────────────────────────────────── */}
      <div className="px-2 pb-4">
        <button
          onClick={() => setCollapsed((c) => !c)}
          className={cn(
            'w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-gray-500',
            'hover:bg-gray-100 hover:text-gray-700 transition-colors',
            collapsed && 'justify-center',
          )}
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <>
              <ChevronLeft className="h-4 w-4" />
              <span>Collapse</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
};

export default Sidebar;
