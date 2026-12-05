/**
 * src/pages/ProjectsPage.tsx
 * ----------------------------
 * Connector Bridge Management Page.
 *
 * Enables users to:
 *   - Choose from multiple platform connections (e.g. Test, Pre-Prod, Prod)
 *   - Discover live ONES and Jira projects from the selected environment
 *   - Select an ONES project and work item type
 *   - Select a Jira project and issue type
 *   - Choose sync method (bidirectional or unidirectional)
 *   - Configure ticket creation sync policy
 *   - Establish a bridge pair and navigate directly to field mapping & transformation
 */

import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  GitMerge,
  ArrowRight,
  ArrowLeftRight,
  ArrowLeft,
  Trash2,
  SlidersHorizontal,
  RefreshCw,
  Plus,
  ToggleLeft,
  ToggleRight,
  Server,
} from 'lucide-react';

import { api } from '@/lib/api';
import type { ProjectPair, OnesProject, JiraProject, WorkItemType, Connection } from '@/types';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';

export default function ProjectsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [isCreatingBridge, setIsCreatingBridge] = useState(false);

  // Selected Bridge Form State
  const [selectedOnesConnectionId, setSelectedOnesConnectionId] = useState<number | ''>('');
  const [selectedJiraConnectionId, setSelectedJiraConnectionId] = useState<number | ''>('');
  const [selectedOnesProjectUuid, setSelectedOnesProjectUuid] = useState('');
  const [selectedOnesWorkItemType, setSelectedOnesWorkItemType] = useState('');
  const [selectedJiraProjectKey, setSelectedJiraProjectKey] = useState('');
  const [selectedJiraIssueType, setSelectedJiraIssueType] = useState('');
  const [syncDirection, setSyncDirection] = useState<'both' | 'ones_to_jira' | 'jira_to_ones'>('both');
  const [syncTicketCreation, setSyncTicketCreation] = useState(true);

  // Manual fallback inputs (in case credentials aren't live yet)
  const [manualMode, setManualMode] = useState(false);
  const [manualOnesName, setManualOnesName] = useState('');
  const [manualOnesUuid, setManualOnesUuid] = useState('');
  const [manualJiraKey, setManualJiraKey] = useState('');

  // 0. Fetch Configured Connections
  const { data: connectionsData, isLoading: loadingConnections } = useQuery({
    queryKey: ['connections'],
    queryFn: () => api.connections.getAll(),
  });
  const allConnections: Connection[] = Array.isArray(connectionsData)
    ? connectionsData
    : Array.isArray((connectionsData as any)?.data)
    ? (connectionsData as any).data
    : [];
  const onesConnections = allConnections.filter(
    c => c.platform?.toLowerCase() === 'ones'
  );
  const jiraConnections = allConnections.filter(
    c => c.platform?.toLowerCase() === 'jira'
  );

  // Set default connection if only one exists and none currently selected
  useEffect(() => {
    if (selectedOnesConnectionId === '' && onesConnections.length === 1) {
      setSelectedOnesConnectionId(onesConnections[0].id);
    }
    if (selectedJiraConnectionId === '' && jiraConnections.length === 1) {
      setSelectedJiraConnectionId(jiraConnections[0].id);
    }
  }, [onesConnections, jiraConnections, selectedOnesConnectionId, selectedJiraConnectionId]);

  // 1. Fetch Existing Project Pairs (Bridges)
  const { data: bridgesData, isLoading: loadingBridges } = useQuery({
    queryKey: ['projects'],
    queryFn: () => api.projects.getAll(),
  });
  const bridges: ProjectPair[] = bridgesData?.data || [];

  // 2. Discover Live ONES Projects based on selected connection
  const {
    data: onesProjectsData,
    isLoading: loadingOnesProjects,
    refetch: refetchOnesProjects,
  } = useQuery({
    queryKey: ['discover-ones-projects', selectedOnesConnectionId],
    queryFn: () =>
      api.projects.discoverOnes(selectedOnesConnectionId ? Number(selectedOnesConnectionId) : undefined),
    enabled: isCreatingBridge && !manualMode,
    staleTime: 30_000,
  });
  const onesProjects: OnesProject[] = onesProjectsData?.data || [];

  // 3. Discover Live ONES Types for Selected Project
  const { data: onesTypesData, isLoading: loadingOnesTypes } = useQuery({
    queryKey: ['discover-ones-types', selectedOnesProjectUuid, selectedOnesConnectionId],
    queryFn: () =>
      api.projects.discoverOnesTypes(
        selectedOnesProjectUuid,
        selectedOnesConnectionId ? Number(selectedOnesConnectionId) : undefined
      ),
    enabled: !!selectedOnesProjectUuid && !manualMode,
  });
  const onesTypes: WorkItemType[] = onesTypesData?.data || [];

  // 4. Discover Live Jira Projects based on selected connection
  const {
    data: jiraProjectsData,
    isLoading: loadingJiraProjects,
    refetch: refetchJiraProjects,
  } = useQuery({
    queryKey: ['discover-jira-projects', selectedJiraConnectionId],
    queryFn: () =>
      api.projects.discoverJira(selectedJiraConnectionId ? Number(selectedJiraConnectionId) : undefined),
    enabled: isCreatingBridge && !manualMode,
    staleTime: 30_000,
  });
  const jiraProjects: JiraProject[] = jiraProjectsData?.data || [];

  // 5. Discover Live Jira Types for Selected Project
  const { data: jiraTypesData, isLoading: loadingJiraTypes } = useQuery({
    queryKey: ['discover-jira-types', selectedJiraProjectKey, selectedJiraConnectionId],
    queryFn: () =>
      api.projects.discoverJiraTypes(
        selectedJiraProjectKey,
        selectedJiraConnectionId ? Number(selectedJiraConnectionId) : undefined
      ),
    enabled: !!selectedJiraProjectKey && !manualMode,
  });
  const jiraTypes: WorkItemType[] = jiraTypesData?.data || [];

  // Create Bridge Mutation
  const createBridgeMutation = useMutation({
    mutationFn: (payload: any) => api.projects.create(payload),
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      toast({ title: 'Connector Bridge Established!', variant: 'success' });
      setIsCreatingBridge(false);
      resetForm();
      const newId = res.data?.id;
      if (newId) {
        navigate(`/projects/${newId}/fields`);
      }
    },
    onError: (err: any) => {
      toast({ title: 'Failed to establish bridge', description: err.message, variant: 'error' });
    },
  });

  // Toggle Bridge State
  const toggleMutation = useMutation({
    mutationFn: (id: number) => api.projects.toggle(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      toast({ title: 'Bridge status updated', variant: 'success' });
    },
  });

  // Delete Bridge Mutation
  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.projects.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      toast({ title: 'Bridge removed', variant: 'success' });
    },
  });

  const resetForm = () => {
    setSelectedOnesConnectionId(onesConnections.length === 1 ? onesConnections[0].id : '');
    setSelectedJiraConnectionId(jiraConnections.length === 1 ? jiraConnections[0].id : '');
    setSelectedOnesProjectUuid('');
    setSelectedOnesWorkItemType('');
    setSelectedJiraProjectKey('');
    setSelectedJiraIssueType('');
    setManualOnesName('');
    setManualOnesUuid('');
    setManualJiraKey('');
    setSyncDirection('both');
    setSyncTicketCreation(true);
  };

  const handleEstablishBridge = () => {
    let onesUuid = selectedOnesProjectUuid;
    let onesName = '';
    let jiraKey = selectedJiraProjectKey;

    if (manualMode) {
      onesUuid = manualOnesUuid;
      onesName = manualOnesName || manualOnesUuid;
      jiraKey = manualJiraKey;
    } else {
      const p = onesProjects.find(x => x.uuid === selectedOnesProjectUuid);
      onesName = p ? p.name : selectedOnesProjectUuid;
    }

    if (!onesUuid || !jiraKey) {
      toast({
        title: 'Missing required project',
        description: 'Please choose both ONES and Jira projects.',
        variant: 'error',
      });
      return;
    }

    createBridgeMutation.mutate({
      ones_connection_id: selectedOnesConnectionId ? Number(selectedOnesConnectionId) : null,
      jira_connection_id: selectedJiraConnectionId ? Number(selectedJiraConnectionId) : null,
      ones_project_uuid: onesUuid,
      ones_project_name: onesName,
      jira_project_key: jiraKey.toUpperCase(),
      ones_issue_type: selectedOnesWorkItemType || null,
      jira_issue_type: selectedJiraIssueType || null,
      direction: syncDirection,
      enabled: true,
      sync_ticket_creation: syncTicketCreation,
    });
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <GitMerge className="w-6 h-6 text-indigo-600" />
            Connector Bridge (ONES ↔ Jira)
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Browse discovered projects from both platforms across environments (Test, Pre-Prod, Prod), pair them with work item types, and establish sync bridges.
          </p>
        </div>
        {!isCreatingBridge && (
          <Button
            onClick={() => setIsCreatingBridge(true)}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            <Plus className="w-4 h-4" /> Establish New Bridge
          </Button>
        )}
      </div>

      {/* Bridge Creator Panel */}
      {isCreatingBridge && (
        <Card className="border-indigo-200 shadow-md bg-gradient-to-b from-indigo-50/40 to-white">
          <CardHeader className="border-b border-indigo-100 pb-4">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-lg text-indigo-950 font-semibold flex items-center gap-2">
                  ⚡ New Connector Bridge Setup
                </CardTitle>
                <p className="text-xs text-indigo-700 mt-0.5">
                  Select your source environment, project, and issue types to bridge their tickets and workflows.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setManualMode(!manualMode)}
                  className="text-xs text-indigo-600 hover:text-indigo-800 underline"
                >
                  {manualMode ? 'Switch to Discovery Dropdowns' : 'Manual Entry Mode'}
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsCreatingBridge(false);
                    resetForm();
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-6 space-y-6">
            {/* Two-Sided Project & Type Selector */}
            <div className="grid grid-cols-1 lg:grid-cols-11 gap-4 items-center">
              {/* ONES Side (5 cols) */}
              <div className="lg:col-span-5 bg-purple-50/60 border border-purple-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full bg-purple-600 inline-block" />
                    <h3 className="font-semibold text-purple-900 text-sm">ONES Platform</h3>
                  </div>
                  {!manualMode && (
                    <button
                      type="button"
                      onClick={() => refetchOnesProjects()}
                      disabled={loadingOnesProjects}
                      className="text-xs text-purple-600 hover:text-purple-800 flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingOnesProjects ? 'animate-spin' : ''}`} /> Refresh
                    </button>
                  )}
                </div>

                {/* ONES Environment Dropdown */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-purple-900 flex items-center gap-1">
                      <Server className="w-3.5 h-3.5 text-purple-600" /> ONES Environment / Connection
                    </label>
                    <Link
                      to="/settings"
                      className="text-[11px] text-purple-600 hover:underline flex items-center gap-0.5"
                    >
                      + Add / Manage
                    </Link>
                  </div>
                  <select
                    value={selectedOnesConnectionId}
                    onChange={e => {
                      const val = e.target.value ? Number(e.target.value) : '';
                      setSelectedOnesConnectionId(val);
                      setSelectedOnesProjectUuid('');
                      setSelectedOnesWorkItemType('');
                    }}
                    className="w-full px-3 py-2 text-sm bg-white border border-purple-200 rounded-lg focus:ring-2 focus:ring-purple-500 focus:outline-none"
                  >
                    <option value="">
                      {onesConnections.length === 0
                        ? '-- No ONES Connections Configured (Add in Settings) --'
                        : '-- Select ONES Connection (e.g. Test, Prod) --'}
                    </option>
                    {onesConnections.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.base_url})
                      </option>
                    ))}
                  </select>
                </div>

                {!manualMode ? (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-purple-900 mb-1">
                        Select ONES Project
                      </label>
                      <select
                        value={selectedOnesProjectUuid}
                        onChange={e => {
                          setSelectedOnesProjectUuid(e.target.value);
                          setSelectedOnesWorkItemType('');
                        }}
                        disabled={!selectedOnesConnectionId && onesConnections.length > 0}
                        className="w-full px-3 py-2 text-sm bg-white border border-purple-200 rounded-lg focus:ring-2 focus:ring-purple-500 focus:outline-none disabled:bg-gray-100 disabled:text-gray-400"
                      >
                        <option value="">
                          {!selectedOnesConnectionId && onesConnections.length > 0
                            ? '-- Select an Environment first --'
                            : '-- Choose ONES Project --'}
                        </option>
                        {onesProjects.map(p => (
                          <option key={p.uuid} value={p.uuid}>
                            {p.name} ({p.uuid.slice(0, 8)}...)
                          </option>
                        ))}
                      </select>
                      {onesProjects.length === 0 && !loadingOnesProjects && selectedOnesConnectionId && (
                        <p className="text-[11px] text-amber-700 mt-1">
                          {(onesProjectsData as any)?.error
                            ? `Error from ONES: ${(onesProjectsData as any).error}`
                            : 'No projects returned for this connection. Check credentials or use manual mode.'}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-purple-900 mb-1">
                        Work Item / Task Type
                      </label>
                      <select
                        value={selectedOnesWorkItemType}
                        onChange={e => setSelectedOnesWorkItemType(e.target.value)}
                        disabled={!selectedOnesProjectUuid || loadingOnesTypes}
                        className="w-full px-3 py-2 text-sm bg-white border border-purple-200 rounded-lg focus:ring-2 focus:ring-purple-500 focus:outline-none disabled:bg-gray-100 disabled:text-gray-400"
                      >
                        <option value="">Any / Default Work Item Type</option>
                        {onesTypes.map(t => (
                          <option key={t.uuid || t.name} value={t.uuid || t.name}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-purple-900 mb-1">ONES Project Name</label>
                      <input
                        type="text"
                        value={manualOnesName}
                        onChange={e => setManualOnesName(e.target.value)}
                        placeholder="e.g. Core App Platform"
                        className="w-full px-3 py-2 text-sm bg-white border border-purple-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-purple-900 mb-1">ONES Project UUID</label>
                      <input
                        type="text"
                        value={manualOnesUuid}
                        onChange={e => setManualOnesUuid(e.target.value)}
                        placeholder="UUID from ONES URL"
                        className="w-full px-3 py-2 text-sm bg-white border border-purple-200 rounded-lg font-mono text-xs"
                      />
                    </div>
                  </>
                )}
              </div>

              {/* Center Connection Indicator (1 col) */}
              <div className="lg:col-span-1 flex flex-col items-center justify-center py-2">
                <div className="w-10 h-10 rounded-full bg-indigo-100 border border-indigo-300 flex items-center justify-center text-indigo-700 shadow-sm">
                  {syncDirection === 'both' && <ArrowLeftRight className="w-5 h-5" />}
                  {syncDirection === 'ones_to_jira' && <ArrowRight className="w-5 h-5" />}
                  {syncDirection === 'jira_to_ones' && <ArrowLeft className="w-5 h-5" />}
                </div>
                <span className="text-[10px] uppercase font-bold text-indigo-600 mt-1">Bridge</span>
              </div>

              {/* Jira Side (5 cols) */}
              <div className="lg:col-span-5 bg-sky-50/60 border border-sky-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-full bg-sky-600 inline-block" />
                    <h3 className="font-semibold text-sky-900 text-sm">Jira Cloud</h3>
                  </div>
                  {!manualMode && (
                    <button
                      type="button"
                      onClick={() => refetchJiraProjects()}
                      disabled={loadingJiraProjects}
                      className="text-xs text-sky-600 hover:text-sky-800 flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingJiraProjects ? 'animate-spin' : ''}`} /> Refresh
                    </button>
                  )}
                </div>

                {/* Jira Environment Dropdown */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-sky-900 flex items-center gap-1">
                      <Server className="w-3.5 h-3.5 text-sky-600" /> Jira Environment / Connection
                    </label>
                    <Link
                      to="/settings"
                      className="text-[11px] text-sky-600 hover:underline flex items-center gap-0.5"
                    >
                      + Add / Manage
                    </Link>
                  </div>
                  <select
                    value={selectedJiraConnectionId}
                    onChange={e => {
                      const val = e.target.value ? Number(e.target.value) : '';
                      setSelectedJiraConnectionId(val);
                      setSelectedJiraProjectKey('');
                      setSelectedJiraIssueType('');
                    }}
                    className="w-full px-3 py-2 text-sm bg-white border border-sky-200 rounded-lg focus:ring-2 focus:ring-sky-500 focus:outline-none"
                  >
                    <option value="">
                      {jiraConnections.length === 0
                        ? '-- No Jira Connections Configured (Add in Settings) --'
                        : '-- Select Jira Connection (e.g. Staging, Prod) --'}
                    </option>
                    {jiraConnections.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.base_url})
                      </option>
                    ))}
                  </select>
                </div>

                {!manualMode ? (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-sky-900 mb-1">
                        Select Jira Project
                      </label>
                      <select
                        value={selectedJiraProjectKey}
                        onChange={e => {
                          setSelectedJiraProjectKey(e.target.value);
                          setSelectedJiraIssueType('');
                        }}
                        disabled={!selectedJiraConnectionId && jiraConnections.length > 0}
                        className="w-full px-3 py-2 text-sm bg-white border border-sky-200 rounded-lg focus:ring-2 focus:ring-sky-500 focus:outline-none disabled:bg-gray-100 disabled:text-gray-400"
                      >
                        <option value="">
                          {!selectedJiraConnectionId && jiraConnections.length > 0
                            ? '-- Select an Environment first --'
                            : '-- Choose Jira Project --'}
                        </option>
                        {jiraProjects.map(p => (
                          <option key={p.key} value={p.key}>
                            {p.name} ({p.key})
                          </option>
                        ))}
                      </select>
                      {jiraProjects.length === 0 && !loadingJiraProjects && selectedJiraConnectionId && (
                        <p className="text-[11px] text-amber-700 mt-1">
                          {(jiraProjectsData as any)?.error
                            ? `Error from Jira: ${(jiraProjectsData as any).error}`
                            : 'No Jira projects returned for this connection. Check credentials or use manual mode.'}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-sky-900 mb-1">
                        Jira Issue Type
                      </label>
                      <select
                        value={selectedJiraIssueType}
                        onChange={e => setSelectedJiraIssueType(e.target.value)}
                        disabled={!selectedJiraProjectKey || loadingJiraTypes}
                        className="w-full px-3 py-2 text-sm bg-white border border-sky-200 rounded-lg focus:ring-2 focus:ring-sky-500 focus:outline-none disabled:bg-gray-100 disabled:text-gray-400"
                      >
                        <option value="">Any / Default Issue Type</option>
                        {jiraTypes.map(t => (
                          <option key={t.id || t.name} value={t.name}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="block text-xs font-semibold text-sky-900 mb-1">Jira Project Key</label>
                    <input
                      type="text"
                      value={manualJiraKey}
                      onChange={e => setManualJiraKey(e.target.value.toUpperCase())}
                      placeholder="e.g. PROJ"
                      className="w-full px-3 py-2 text-sm bg-white border border-sky-200 rounded-lg uppercase font-mono text-xs"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Bridge Policies & Direction */}
            <div className="bg-white border border-gray-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                  Syncing Method
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: 'both', label: '↔ Bidirectional', desc: 'Sync changes both ways' },
                    { value: 'ones_to_jira', label: '→ ONES to Jira', desc: 'ONES is source' },
                    { value: 'jira_to_ones', label: '← Jira to ONES', desc: 'Jira is source' },
                  ].map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setSyncDirection(opt.value as any)}
                      className={`p-2.5 rounded-lg border text-left text-xs transition-all ${
                        syncDirection === opt.value
                          ? 'border-indigo-600 bg-indigo-50/60 font-semibold text-indigo-900 shadow-sm'
                          : 'border-gray-200 hover:bg-gray-50 text-gray-700'
                      }`}
                    >
                      <div>{opt.label}</div>
                      <div className="text-[10px] text-gray-400 mt-0.5">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider">
                  Ticket Creation Policy
                </label>
                <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-lg border border-gray-200">
                  <input
                    type="checkbox"
                    id="sync-ticket-creation"
                    checked={syncTicketCreation}
                    onChange={e => setSyncTicketCreation(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded text-indigo-600 focus:ring-indigo-500 border-gray-300"
                  />
                  <div>
                    <label
                      htmlFor="sync-ticket-creation"
                      className="text-xs font-semibold text-gray-800 cursor-pointer"
                    >
                      Start from creation of tickets
                    </label>
                    <p className="text-[11px] text-gray-500 mt-0.5">
                      Automatically creates a corresponding twin issue in the target system whenever a ticket is newly created.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Submit Action */}
            <div className="flex justify-end gap-3 pt-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setIsCreatingBridge(false);
                  resetForm();
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={handleEstablishBridge}
                disabled={createBridgeMutation.isPending}
                className="bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-2 px-6"
              >
                <GitMerge className="w-4 h-4" />
                {createBridgeMutation.isPending ? 'Establishing...' : 'Establish Bridge & Configure Fields'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Established Bridges List */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900 flex items-center gap-2">
            Active Bridges ({bridges.length})
          </h2>
          {allConnections.length > 0 && (
            <div className="text-xs text-gray-500 flex items-center gap-2">
              <Server className="w-3.5 h-3.5 text-gray-400" />
              <span>
                Environments: {onesConnections.length} ONES, {jiraConnections.length} Jira
              </span>
            </div>
          )}
        </div>

        {loadingBridges || loadingConnections ? (
          <div className="p-12 text-center text-gray-400">Loading bridges and environments...</div>
        ) : bridges.length === 0 ? (
          <Card className="p-12 text-center border-dashed">
            <GitMerge className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <h3 className="text-sm font-semibold text-gray-700">No connector bridges established yet</h3>
            <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
              Connect your first ONES and Jira projects across Test, Pre-Prod, or Production environments to begin synchronizing issues, fields, and workflows.
            </p>
            <Button onClick={() => setIsCreatingBridge(true)} className="mt-4" size="sm">
              <Plus className="w-4 h-4 mr-1" /> Establish First Bridge
            </Button>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {bridges.map(b => (
              <Card key={b.id} className="border-gray-200 hover:border-indigo-200 transition-all shadow-sm">
                <CardContent className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  {/* Left: Project Names & Issue Types */}
                  <div className="flex items-center gap-4 flex-1">
                    {/* ONES side */}
                    <div className="p-3 bg-purple-50 rounded-lg border border-purple-100 min-w-[220px]">
                      {b.ones_connection_name && (
                        <div className="text-[10px] font-semibold text-purple-700 bg-purple-200/60 inline-flex items-center gap-1 px-1.5 py-0.5 rounded mb-1">
                          <Server className="w-2.5 h-2.5" /> Env: {b.ones_connection_name}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5 text-xs font-bold text-purple-900">
                        🟣 {b.ones_project_name}
                      </div>
                      <div className="text-[11px] text-purple-700 mt-0.5">
                        Type: <span className="font-semibold">{b.ones_issue_type || 'All types'}</span>
                      </div>
                      <div className="text-[10px] text-gray-400 font-mono mt-0.5 truncate max-w-[200px]">
                        {b.ones_project_uuid}
                      </div>
                    </div>

                    {/* Direction badge */}
                    <div className="flex flex-col items-center gap-1 px-2">
                      <span className="text-xs px-2.5 py-1 rounded-full font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        {b.direction === 'both'
                          ? '↔ Bidirectional'
                          : b.direction === 'ones_to_jira'
                          ? '→ ONES to Jira'
                          : '← Jira to ONES'}
                      </span>
                      {b.sync_ticket_creation && (
                        <span className="text-[10px] text-emerald-600 font-medium">● Auto-creates tickets</span>
                      )}
                    </div>

                    {/* Jira side */}
                    <div className="p-3 bg-sky-50 rounded-lg border border-sky-100 min-w-[220px]">
                      {b.jira_connection_name && (
                        <div className="text-[10px] font-semibold text-sky-700 bg-sky-200/60 inline-flex items-center gap-1 px-1.5 py-0.5 rounded mb-1">
                          <Server className="w-2.5 h-2.5" /> Env: {b.jira_connection_name}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5 text-xs font-bold text-sky-900">
                        🔵 Project: {b.jira_project_key}
                      </div>
                      <div className="text-[11px] text-sky-700 mt-0.5">
                        Type: <span className="font-semibold">{b.jira_issue_type || 'All types'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Right: Actions */}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => toggleMutation.mutate(b.id)}
                      className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-900"
                    >
                      {b.enabled ? (
                        <span className="flex items-center gap-1 text-emerald-600">
                          <ToggleRight className="w-5 h-5 text-emerald-600" /> Active
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 text-gray-400">
                          <ToggleLeft className="w-5 h-5" /> Paused
                        </span>
                      )}
                    </button>

                    <Button
                      size="sm"
                      onClick={() => navigate(`/projects/${b.id}/fields`)}
                      className="flex items-center gap-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      Map Fields & Transformations
                    </Button>

                    <button
                      type="button"
                      onClick={() => {
                        if (confirm('Delete this connector bridge? Existing tickets will remain intact.')) {
                          deleteMutation.mutate(b.id);
                        }
                      }}
                      className="text-gray-400 hover:text-red-600 p-1.5 rounded transition-colors"
                      title="Delete Bridge"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
