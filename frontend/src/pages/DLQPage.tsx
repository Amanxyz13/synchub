/**
 * frontend/src/pages/DLQPage.tsx
 * --------------------------------
 * Dead Letter Queue manager.
 * View, retry, and resolve failed sync events.
 */

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, CheckCircle, ChevronDown, ChevronRight, AlertCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { useToast } from '@/components/ui/Toast';
import { formatDate } from '@/lib/utils';

export default function DLQPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showResolved, setShowResolved] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['dlq', showResolved],
    queryFn: () => api.dlq.getAll({ resolved: showResolved }),
    refetchInterval: 30000,
  });
  const items = data?.data || [];
  const unresolved = items.filter((i: any) => !i.resolved).length;

  const retryMutation = useMutation({
    mutationFn: (id: number) => api.dlq.retry(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dlq'] });
      toast({ title: 'Event requeued for retry', variant: 'success' });
    },
    onError: (err: any) => {
      toast({ title: 'Retry failed', description: err.message, variant: 'error' });
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (id: number) => api.dlq.resolve(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dlq'] });
      toast({ title: 'Marked as resolved', variant: 'success' });
    },
  });

  const bulkRetryMutation = useMutation({
    mutationFn: () =>
      Promise.all(
        items.filter((i: any) => !i.resolved).map((i: any) => api.dlq.retry(i.id))
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dlq'] });
      toast({ title: `${unresolved} events requeued`, variant: 'success' });
    },
  });

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-gray-900">Dead Letter Queue</h1>
            {unresolved > 0 && (
              <span className="px-2 py-0.5 bg-red-100 text-red-700 text-sm font-bold rounded-full">
                {unresolved} pending
              </span>
            )}
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Events that failed after all retries. Review the error and retry or resolve.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => setShowResolved(v => !v)}
          >
            {showResolved ? 'Hide resolved' : 'Show resolved'}
          </Button>
          {unresolved > 0 && (
            <Button
              variant="secondary"
              onClick={() => bulkRetryMutation.mutate()}
              disabled={bulkRetryMutation.isPending}
              className="flex items-center gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${bulkRetryMutation.isPending ? 'animate-spin' : ''}`} />
              Retry All ({unresolved})
            </Button>
          )}
        </div>
      </div>

      {/* Info box */}
      {unresolved === 0 && !isLoading && (
        <div className="flex items-center gap-3 p-4 bg-green-50 border border-green-200 rounded-xl text-green-800">
          <CheckCircle className="w-5 h-5 shrink-0" />
          <span className="text-sm">Dead Letter Queue is empty — all events processed successfully.</span>
        </div>
      )}

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-gray-400">Loading...</div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center text-gray-400">No items in DLQ</div>
          ) : (
            <div className="divide-y">
              {items.map((item: any) => (
                <div key={item.id}>
                  <div
                    className={`flex items-center gap-3 px-4 py-3 hover:bg-gray-50 cursor-pointer ${item.resolved ? 'opacity-50' : ''}`}
                    onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}
                  >
                    <span className="text-gray-300">
                      {expandedId === item.id
                        ? <ChevronDown className="w-4 h-4" />
                        : <ChevronRight className="w-4 h-4" />}
                    </span>

                    <AlertCircle className={`w-4 h-4 shrink-0 ${item.resolved ? 'text-gray-300' : 'text-red-400'}`} />

                    <span className="text-xs text-gray-500 w-40 shrink-0">
                      {formatDate(item.created_at)}
                    </span>

                    <span className="font-mono text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                      {item.failure_reason || 'unknown'}
                    </span>

                    <span className="text-xs text-red-600 flex-1 truncate">
                      {item.error_message}
                    </span>

                    <span className="text-xs text-gray-400 shrink-0">
                      {item.retry_count} retries
                    </span>

                    {item.resolved ? (
                      <Badge variant="success">Resolved</Badge>
                    ) : (
                      <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => retryMutation.mutate(item.id)}
                          disabled={retryMutation.isPending}
                          className="flex items-center gap-1"
                        >
                          <RefreshCw className={`w-3 h-3 ${retryMutation.isPending ? 'animate-spin' : ''}`} />
                          Retry
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => resolveMutation.mutate(item.id)}
                          disabled={resolveMutation.isPending}
                          className="text-gray-400 hover:text-gray-600"
                        >
                          Resolve
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Expanded payload */}
                  {expandedId === item.id && (
                    <div className="px-10 pb-4 bg-gray-50 border-t">
                      <div className="mt-3">
                        <p className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">
                          Event Payload
                        </p>
                        <pre className="text-xs bg-gray-900 text-green-400 p-4 rounded-lg overflow-x-auto max-h-64">
                          {JSON.stringify(item.payload, null, 2)}
                        </pre>
                      </div>
                      {item.resolved_by && (
                        <p className="text-xs text-gray-400 mt-2">
                          Resolved by {item.resolved_by} on {formatDate(item.resolved_at)}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
