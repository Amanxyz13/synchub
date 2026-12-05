/**
 * src/components/ui/Toast.tsx
 * Toast notification system built on @radix-ui/react-toast.
 *
 * Exports:
 *   ToastProvider – wrap your app to enable toasts
 *   useToast      – hook to trigger toasts from anywhere
 *
 * Toast types: success | error | warning | info
 */

import React, { createContext, useCallback, useContext, useState } from 'react';
import * as RadixToast from '@radix-ui/react-toast';
import { CheckCircle, XCircle, AlertTriangle, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';

/* ── Types ─────────────────────────────────────────────────────────────── */

export type ToastType = 'success' | 'error' | 'warning' | 'info';

interface ToastMessage {
  id: string;
  type?: ToastType;
  variant?: ToastType;
  title: string;
  description?: string;
  duration?: number;
}

interface ToastContextValue {
  toast: (message: Omit<ToastMessage, 'id'>) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  warning: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

/* ── Context ───────────────────────────────────────────────────────────── */

const ToastContext = createContext<ToastContextValue | null>(null);

/* ── Style map ─────────────────────────────────────────────────────────── */

const toastStyles: Record<
  ToastType,
  { container: string; icon: React.ReactNode }
> = {
  success: {
    container: 'border-emerald-200 bg-white',
    icon: <CheckCircle className="h-5 w-5 text-emerald-500 shrink-0" />,
  },
  error: {
    container: 'border-red-200 bg-white',
    icon: <XCircle className="h-5 w-5 text-red-500 shrink-0" />,
  },
  warning: {
    container: 'border-yellow-200 bg-white',
    icon: <AlertTriangle className="h-5 w-5 text-yellow-500 shrink-0" />,
  },
  info: {
    container: 'border-blue-200 bg-white',
    icon: <Info className="h-5 w-5 text-blue-500 shrink-0" />,
  },
};

/* ── ToastProvider ─────────────────────────────────────────────────────── */

interface ToastProviderProps {
  children: React.ReactNode;
}

export const ToastProvider: React.FC<ToastProviderProps> = ({ children }) => {
  const [messages, setMessages] = useState<ToastMessage[]>([]);

  const dismiss = useCallback((id: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const toast = useCallback((msg: Omit<ToastMessage, 'id'> & { variant?: ToastType }) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const resolved: ToastMessage = { ...msg, type: msg.type ?? msg.variant ?? 'info', id };
    setMessages((prev) => [...prev.slice(-4), resolved]);
    // Auto-dismiss
    const duration = msg.duration ?? 5000;
    setTimeout(() => dismiss(id), duration);
  }, [dismiss]);

  const success = useCallback(
    (title: string, description?: string) => toast({ type: 'success', title, description }),
    [toast],
  );
  const error = useCallback(
    (title: string, description?: string) => toast({ type: 'error', title, description }),
    [toast],
  );
  const warning = useCallback(
    (title: string, description?: string) => toast({ type: 'warning', title, description }),
    [toast],
  );
  const info = useCallback(
    (title: string, description?: string) => toast({ type: 'info', title, description }),
    [toast],
  );

  return (
    <ToastContext.Provider value={{ toast, success, error, warning, info }}>
      <RadixToast.Provider swipeDirection="right">
        {children}
        {messages.map((msg) => {
          const style = toastStyles[msg.type ?? 'info'];
          return (
            <RadixToast.Root
              key={msg.id}
              open={true}
              onOpenChange={(open) => !open && dismiss(msg.id)}
              duration={msg.duration ?? 5000}
              className={cn(
                'flex items-start gap-3 p-4 rounded-xl border shadow-lg',
                'data-[state=open]:animate-fade-in',
                'data-[state=closed]:opacity-0 data-[state=closed]:scale-95',
                'transition-all duration-200',
                style.container,
              )}
            >
              {style.icon}
              <div className="flex-1 min-w-0">
                <RadixToast.Title className="text-sm font-semibold text-gray-900">
                  {msg.title}
                </RadixToast.Title>
                {msg.description && (
                  <RadixToast.Description className="mt-0.5 text-xs text-gray-500">
                    {msg.description}
                  </RadixToast.Description>
                )}
              </div>
              <RadixToast.Close asChild>
                <button
                  onClick={() => dismiss(msg.id)}
                  className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </RadixToast.Close>
            </RadixToast.Root>
          );
        })}
        <RadixToast.Viewport className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 w-[380px] max-w-[100vw]" />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
};

/* ── useToast hook ─────────────────────────────────────────────────────── */

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used inside <ToastProvider>');
  }
  return ctx;
}
