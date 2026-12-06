/**
 * frontend/src/components/ValueMapPanel.tsx
 * -------------------------------------------
 * Planview Hub-style Option & Dropdown Value Mapper.
 *
 * For single-select, multi-select, and status/priority fields:
 * - Dynamically fetches allowed options from ONES and Jira APIs
 * - Provides side-by-side dropdown pairing (ONES Option ↔ Jira Option)
 * - Enables quick auto-matching by name
 * - Allows setting fallback default values for unmapped choices
 */

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { X, Plus, Trash2, Wand2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import type { FieldMapping, FieldOption } from '@/types';

interface Props {
  fieldMapping: FieldMapping;
  sourcePlatform?: string;
  targetPlatform?: string;
  onesProjectUuid: string;
  jiraProjectKey: string;
  onesIssueType?: string | null;
  jiraIssueType?: string | null;
  onesConnectionId?: number | null;
  jiraConnectionId?: number | null;
  onClose: () => void;
}

export function ValueMapPanel({
  fieldMapping,
  sourcePlatform = 'ones',
  targetPlatform = 'jira',
  onesProjectUuid,
  jiraProjectKey,
  onesIssueType,
  jiraIssueType,
  onesConnectionId,
  jiraConnectionId,
  onClose,
}: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const leftIsOnes = sourcePlatform.toLowerCase() === 'ones';
  const rightIsOnes = targetPlatform.toLowerCase() === 'ones';

  const [selectedOnesOption, setSelectedOnesOption] = useState('');
  const [selectedJiraOption, setSelectedJiraOption] = useState('');
  const [customMode, setCustomMode] = useState(false);

  // 1. Load Current Value Mappings from DB
  const { data: mappingsData, isLoading: loadingMappings } = useQuery({
    queryKey: ['value-mappings', fieldMapping.id],
    queryFn: () => api.valueMappings.getByField(fieldMapping.id),
  });
  const valueMappings = mappingsData?.data || [];

  // 2. Discover Live Side A Options from API
  const leftFieldId = fieldMapping.ones_field_uuid || fieldMapping.field_id || '';
  const { data: onesOptionsData } = useQuery({
    queryKey: ['side-a-field-options', sourcePlatform, onesProjectUuid, leftFieldId, onesConnectionId, onesIssueType],
    queryFn: () =>
      leftIsOnes
        ? api.fieldMappings.discoverOnesFieldOptions(onesProjectUuid, leftFieldId, onesConnectionId, onesIssueType)
        : api.fieldMappings.discoverJiraFieldOptions(onesProjectUuid, leftFieldId, onesConnectionId),
    enabled: !!onesProjectUuid && !!leftFieldId,
  });
  const onesOptions: FieldOption[] = onesOptionsData?.data || [];

  // 3. Discover Live Side B Options from API
  const rightFieldId = fieldMapping.jira_field_id || fieldMapping.field_id || '';
  const { data: jiraOptionsData } = useQuery({
    queryKey: ['side-b-field-options', targetPlatform, jiraProjectKey, rightFieldId, jiraConnectionId, jiraIssueType],
    queryFn: () =>
      rightIsOnes
        ? api.fieldMappings.discoverOnesFieldOptions(jiraProjectKey, rightFieldId, jiraConnectionId, jiraIssueType)
        : api.fieldMappings.discoverJiraFieldOptions(jiraProjectKey, rightFieldId, jiraConnectionId),
    enabled: !!jiraProjectKey && !!rightFieldId,
  });
  const jiraOptions: FieldOption[] = jiraOptionsData?.data || [];

  // Add Mutation
  const addMutation = useMutation({
    mutationFn: (pair: { ones_value: string; jira_value: string }) =>
      api.valueMappings.create(fieldMapping.id, pair),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['value-mappings', fieldMapping.id] });
      queryClient.invalidateQueries({ queryKey: ['field-mappings'] });
      setSelectedOnesOption('');
      setSelectedJiraOption('');
      toast({ title: 'Option mapping linked', variant: 'success' });
    },
    onError: (err: any) => {
      toast({ title: 'Failed to add option mapping', description: err.message, variant: 'error' });
    },
  });

  // Delete Mutation
  const deleteMutation = useMutation({
    mutationFn: (valueId: number) => api.valueMappings.delete(fieldMapping.id, valueId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['value-mappings', fieldMapping.id] });
      queryClient.invalidateQueries({ queryKey: ['field-mappings'] });
    },
  });

  const handleAdd = () => {
    if (!selectedOnesOption.trim() || !selectedJiraOption.trim()) return;
    addMutation.mutate({
      ones_value: selectedOnesOption.trim(),
      jira_value: selectedJiraOption.trim(),
    });
  };

  // Auto-match options by identical or lowercase name
  const handleAutoMatch = () => {
    let matchedCount = 0;
    const existingOnes = new Set(valueMappings.map((vm: any) => vm.ones_value.toLowerCase()));

    onesOptions.forEach(o => {
      const oName = (o.name || o.value || '').trim();
      if (!oName || existingOnes.has(oName.toLowerCase())) return;

      const matchingJira = jiraOptions.find(
        j => (j.name || j.value || '').trim().toLowerCase() === oName.toLowerCase()
      );

      if (matchingJira) {
        addMutation.mutate({
          ones_value: oName,
          jira_value: (matchingJira.name || matchingJira.value).trim(),
        });
        matchedCount++;
      }
    });

    if (matchedCount > 0) {
      toast({ title: `Auto-matched ${matchedCount} options`, variant: 'success' });
    } else {
      toast({ title: 'No additional matching option names found', variant: 'info' });
    }
  };

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 bg-black/30 backdrop-blur-xs z-40 transition-opacity" onClick={onClose} />

      {/* Slide-in Panel */}
      <div className="fixed right-0 top-0 h-full w-full max-w-lg bg-white shadow-2xl z-50 flex flex-col border-l border-gray-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b bg-gray-50/80">
          <div>
            <h2 className="font-bold text-gray-900 text-base flex items-center gap-2">
              Planview Hub Option Mapper
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Field: <span className="font-semibold text-purple-700">{fieldMapping.label}</span> ({fieldMapping.field_type})
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 p-1 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Info Banner & Auto-Match */}
        <div className="px-6 py-3 bg-indigo-50/60 border-b border-indigo-100 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-indigo-900">
              Map allowed choice options between {leftIsOnes ? 'ONES' : 'Side A'} and{' '}
              {rightIsOnes ? 'ONES' : 'Jira'}.
            </p>
            {onesOptions.length > 0 && jiraOptions.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={handleAutoMatch}
                className="text-xs border-indigo-300 text-indigo-700 bg-white hover:bg-indigo-50 flex items-center gap-1.5 shrink-0"
              >
                <Wand2 className="w-3.5 h-3.5 text-indigo-600" /> Auto-Match Names
              </Button>
            )}
          </div>
          {(jiraOptions.some((j: any) => j.observed) ||
            (fieldMapping as any).options?.jira_value_format === 'scalar') && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
              <strong>Jira Database Picker field:</strong> Jira stores numeric row IDs (e.g.{' '}
              <code>287</code>, <code>180</code>) rather than external DB text labels. Choices below
              are row IDs observed in recent issues — or switch to <strong>Custom Text Input</strong>{' '}
              to map any row ID.
            </p>
          )}
        </div>

        {/* Existing Option Mappings List */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
          <div className="grid grid-cols-[1fr,auto,1fr,auto] gap-2 text-[11px] font-bold uppercase tracking-wider text-gray-400 px-1">
            <span className="text-purple-700">{leftIsOnes ? 'ONES Option' : 'Side A (Jira) Option'}</span>
            <span />
            <span className="text-sky-700">{rightIsOnes ? 'Side B (ONES) Option' : 'Jira Option'}</span>
            <span />
          </div>

          {loadingMappings ? (
            <div className="text-center py-10 text-gray-400 text-sm">Loading option mappings...</div>
          ) : valueMappings.length === 0 ? (
            <div className="text-center py-12 border-2 border-dashed border-gray-100 rounded-xl text-gray-400 text-xs">
              No options mapped yet. Select choices below to create a link.
            </div>
          ) : (
            <div className="space-y-2">
              {valueMappings.map((vm: any) => (
                <div
                  key={vm.id}
                  className="grid grid-cols-[1fr,auto,1fr,auto] gap-2 items-center p-2.5 bg-gray-50/80 rounded-lg border border-gray-200 group hover:border-indigo-200 transition-colors"
                >
                  <div className="text-xs font-semibold text-purple-900 bg-purple-50 px-2.5 py-1.5 rounded border border-purple-200 truncate">
                    {vm.ones_value}
                  </div>
                  <div className="text-gray-400 text-xs font-bold">↔</div>
                  <div className="text-xs font-semibold text-sky-900 bg-sky-50 px-2.5 py-1.5 rounded border border-sky-200 truncate">
                    {vm.jira_value}
                  </div>
                  <button
                    onClick={() => deleteMutation.mutate(vm.id)}
                    className="text-gray-300 hover:text-red-600 p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Remove Option Mapping"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Add New Option Mapping Section */}
        <div className="p-6 border-t bg-gray-50/50 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-gray-700 uppercase tracking-wide">
              Connect Option Pair
            </span>
            <button
              type="button"
              onClick={() => setCustomMode(!customMode)}
              className="text-[11px] text-indigo-600 hover:underline"
            >
              {customMode ? 'Use Live Dropdowns' : 'Custom Text Input'}
            </button>
          </div>

          <div className="grid grid-cols-[1fr,auto,1fr] gap-2 items-center">
            {/* ONES Option Picker */}
            {!customMode && onesOptions.length > 0 ? (
              <select
                value={selectedOnesOption}
                onChange={e => setSelectedOnesOption(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-400 focus:outline-none"
              >
                <option value="">-- ONES Choice --</option>
                {onesOptions.map(o => (
                  <option key={o.uuid || o.id || o.name} value={o.name || o.value}>
                    {o.name || o.value}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={selectedOnesOption}
                onChange={e => setSelectedOnesOption(e.target.value)}
                placeholder="ONES option text"
                className="w-full px-3 py-2 text-xs bg-white border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-400 focus:outline-none"
              />
            )}

            <span className="text-gray-400 font-bold text-xs">↔</span>

            {/* Jira Option Picker */}
            {!customMode && jiraOptions.length > 0 ? (
              <select
                value={selectedJiraOption}
                onChange={e => setSelectedJiraOption(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-sky-300 rounded-lg focus:ring-2 focus:ring-sky-400 focus:outline-none"
              >
                <option value="">-- Jira Choice --</option>
                {jiraOptions.map(j => (
                  <option key={j.id || j.value || j.name} value={j.value || j.name}>
                    {j.name || j.value}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={selectedJiraOption}
                onChange={e => setSelectedJiraOption(e.target.value)}
                placeholder="Jira option text"
                className="w-full px-3 py-2 text-xs bg-white border border-sky-300 rounded-lg focus:ring-2 focus:ring-sky-400 focus:outline-none"
              />
            )}
          </div>

          <Button
            onClick={handleAdd}
            disabled={addMutation.isPending || !selectedOnesOption || !selectedJiraOption}
            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center gap-1.5 text-xs py-2.5"
          >
            <Plus className="w-4 h-4" />
            {addMutation.isPending ? 'Linking...' : 'Link Option Pair'}
          </Button>
        </div>
      </div>
    </>
  );
}
