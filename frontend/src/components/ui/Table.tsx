/**
 * src/components/ui/Table.tsx
 * Accessible data table components for SyncHub.
 * Exports: Table, TableHeader, TableHead, TableBody, TableRow, TableCell.
 */

import React from 'react';
import { cn } from '@/lib/utils';

/* ── Table (wrapper) ──────────────────────────────────────────────────── */

interface TableProps {
  className?: string;
  children: React.ReactNode;
}

export const Table: React.FC<TableProps> = ({ className, children }) => (
  <div className="w-full overflow-x-auto">
    <table className={cn('w-full border-collapse text-sm', className)}>
      {children}
    </table>
  </div>
);

/* ── TableHeader ──────────────────────────────────────────────────────── */

interface TableHeaderProps {
  className?: string;
  children: React.ReactNode;
}

export const TableHeader: React.FC<TableHeaderProps> = ({ className, children }) => (
  <thead className={cn('bg-gray-50 border-b border-gray-200', className)}>
    {children}
  </thead>
);

/* ── TableHead (th cell) ──────────────────────────────────────────────── */

interface TableHeadProps {
  className?: string;
  children?: React.ReactNode;
  align?: 'left' | 'center' | 'right';
}

export const TableHead: React.FC<TableHeadProps> = ({
  className,
  children,
  align = 'left',
}) => (
  <th
    className={cn(
      'px-4 py-3 font-semibold text-xs text-gray-500 uppercase tracking-wider whitespace-nowrap',
      align === 'center' && 'text-center',
      align === 'right' && 'text-right',
      className,
    )}
  >
    {children}
  </th>
);

/* ── TableBody ────────────────────────────────────────────────────────── */

interface TableBodyProps {
  className?: string;
  children: React.ReactNode;
}

export const TableBody: React.FC<TableBodyProps> = ({ className, children }) => (
  <tbody
    className={cn(
      'divide-y divide-gray-100 bg-white',
      className,
    )}
  >
    {children}
  </tbody>
);

/* ── TableRow ─────────────────────────────────────────────────────────── */

interface TableRowProps {
  className?: string;
  children: React.ReactNode;
  onClick?: () => void;
  selected?: boolean;
}

export const TableRow: React.FC<TableRowProps> = ({
  className,
  children,
  onClick,
  selected = false,
}) => (
  <tr
    onClick={onClick}
    className={cn(
      'transition-colors duration-100',
      onClick && 'cursor-pointer hover:bg-gray-50',
      selected && 'bg-brand-50',
      className,
    )}
  >
    {children}
  </tr>
);

/* ── TableCell (td) ───────────────────────────────────────────────────── */

interface TableCellProps {
  className?: string;
  children?: React.ReactNode;
  colSpan?: number;
  align?: 'left' | 'center' | 'right';
}

export const TableCell: React.FC<TableCellProps> = ({
  className,
  children,
  colSpan,
  align = 'left',
}) => (
  <td
    colSpan={colSpan}
    className={cn(
      'px-4 py-3 text-gray-700 whitespace-nowrap',
      align === 'center' && 'text-center',
      align === 'right' && 'text-right',
      className,
    )}
  >
    {children}
  </td>
);
