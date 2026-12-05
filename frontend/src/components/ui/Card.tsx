/**
 * src/components/ui/Card.tsx
 * Composable card container components.
 * Exports: Card, CardHeader, CardTitle, CardContent, CardFooter.
 */

import React from 'react';
import { cn } from '@/lib/utils';

/* ── Card ─────────────────────────────────────────────────────────────── */

interface CardProps {
  className?: string;
  children: React.ReactNode;
  onClick?: () => void;
  hoverable?: boolean;
}

export const Card: React.FC<CardProps> = ({
  className,
  children,
  onClick,
  hoverable = false,
}) => (
  <div
    onClick={onClick}
    className={cn(
      'bg-white rounded-xl border border-gray-200 shadow-card',
      hoverable && 'cursor-pointer hover:shadow-card-hover transition-shadow duration-150',
      className,
    )}
  >
    {children}
  </div>
);

/* ── CardHeader ───────────────────────────────────────────────────────── */

interface CardHeaderProps {
  className?: string;
  children: React.ReactNode;
}

export const CardHeader: React.FC<CardHeaderProps> = ({ className, children }) => (
  <div className={cn('px-5 py-4 border-b border-gray-100 flex items-center gap-3', className)}>
    {children}
  </div>
);

/* ── CardTitle ────────────────────────────────────────────────────────── */

interface CardTitleProps {
  className?: string;
  children: React.ReactNode;
}

export const CardTitle: React.FC<CardTitleProps> = ({ className, children }) => (
  <h3 className={cn('text-base font-semibold text-gray-900 leading-tight', className)}>
    {children}
  </h3>
);

/* ── CardContent ──────────────────────────────────────────────────────── */

interface CardContentProps {
  className?: string;
  children: React.ReactNode;
}

export const CardContent: React.FC<CardContentProps> = ({ className, children }) => (
  <div className={cn('px-5 py-4', className)}>{children}</div>
);

/* ── CardFooter ───────────────────────────────────────────────────────── */

interface CardFooterProps {
  className?: string;
  children: React.ReactNode;
}

export const CardFooter: React.FC<CardFooterProps> = ({ className, children }) => (
  <div
    className={cn(
      'px-5 py-3 border-t border-gray-100 bg-gray-50 rounded-b-xl flex items-center gap-3',
      className,
    )}
  >
    {children}
  </div>
);
