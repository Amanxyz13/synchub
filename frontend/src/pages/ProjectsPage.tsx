/**
 * src/pages/ProjectsPage.tsx
 * ----------------------------
 * Any-to-Any Connector Bridge Management Page.
 *
 * Supports:
 *   - ONES <-> Jira
 *   - Jira <-> Jira (e.g. Jira Sandbox <-> Jira Pre-Prod)
 *   - ONES <-> ONES
 *
 * Enables users to choose the platform & connection on both Side A and Side B,
 * discover live projects and issue types from each connected environment,
 * set direction & creation policy, and jump into Field Mapping.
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

type SidePlatform = 'ones' | 'jira';

export default function ProjectsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [isCreatingBridge, setIsCreatingBridge] = useState(false);

  // Side A (Left) state
  const [leftPlatform, setLeftPlatform] = useState<SidePlatform>('ones');
  const [leftConnectionId, setLeftConnectionId] = useState<number | ''>('');
  const [leftProjectId, setLeftProjectId] = useState('');
  const [leftIssueType, setLeftIssueType] = useState('');

  // Side B (Right) state
  const [rightPlatform, setRightPlatform] = useState<SidePlatform>('jira');
  const [rightConnectionId, setRightConnectionId] = useState<number | ''>('');
  const [rightProjectId, setRightProjectId] = useState('');
  const [rightIssueType, setRightIssueType] = useState('');

  const [syncDirection, setSyncDirection] = useState<'both' | 'ones_to_jira' | 'jira_to_ones'>('both');
  const [syncTicketCreation, setSyncTicketCreation] = useState(true);

  // Manual fallback inputs
  const [manualMode, setManualMode] = useState(false);
  const [manualLeftName, setManualLeftName] = useState('');
  const [manualLeftId, setManualLeftId] = useState('');
  const [manualRightId, setManualRightId] = useState('');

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
  const onesConnections = allConnections.filter((c) => c.platform?.toLowerCase() === 'ones');
  const jiraConnections = allConnections.filter((c) => c.platform?.toLowerCase() === 'jira');

  const leftConnections = leftPlatform === 'ones' ? onesConnections : jiraConnections;
  const rightConnections = rightPlatform === 'ones' ? onesConnections : jiraConnections;

  // Auto-select default connection when only 1 exists for chosen platform
  useEffect(() => {
    if (leftConnectionId === '' && leftConnections.length === 1) {
      setLeftConnectionId(leftConnections[0].id);
    }
  }, [leftPlatform, leftConnections, leftConnectionId]);

  useEffect(() => {
    if (rightConnectionId === '' && rightConnections.length === 1) {
      setRightConnectionId(rightConnections[0].id);
    }
  }, [rightPlatform, rightConnections, rightConnectionId]);

  // 1. Fetch Existing Project Pairs (Bridges)
  const { data: bridgesData, isLoading: loadingBridges } = useQuery({
    queryKey: ['projects'],
    queryFn: () => api.projects.getAll(),
  });
  const bridges: ProjectPair[] = bridgesData?.data || [];

  // 2. Discover Live Projects for Side A
  const {
    data: leftProjectsData,
    isLoading: loadingLeftProjects,
    refetch: refetchLeftProjects,
  } = useQuery({
    queryKey: ['discover-side-projects', 'left', leftPlatform, leftConnectionId],
    queryFn: () =>
      leftPlatform === 'ones'
        ? api.projects.discoverOnes(leftConnectionId ? Number(leftConnectionId) : undefined)
        : api.projects.discoverJira(leftConnectionId ? Number(leftConnectionId) : undefined),
    enabled: isCreatingBridge && !manualMode && (!!leftConnectionId || leftConnections.length === 0),
    staleTime: 30_000,
  });

  // 3. Discover Issue Types for Side A
  const { data: leftTypesData, isLoading: loadingLeftTypes } = useQuery({
    queryKey: ['discover-side-types', 'left', leftPlatform, leftProjectId, leftConnectionId],
    queryFn: () =>
      leftPlatform === 'ones'
        ? api.projects.discoverOnesTypes(leftProjectId, leftConnectionId ? Number(leftConnectionId) : undefined)
        : api.projects.discoverJiraTypes(leftProjectId, leftConnectionId ? Number(leftConnectionId) : undefined),
    enabled: !!leftProjectId && !manualMode,
  });

  // 4. Discover Live Projects for Side B
  const {
    data: rightProjectsData,
    isLoading: loadingRightProjects,
    refetch: refetchRightProjects,
  } = useQuery({
    queryKey: ['discover-side-projects', 'right', rightPlatform, rightConnectionId],
    queryFn: () =>
      rightPlatform === 'ones'
        ? api.projects.discoverOnes(rightConnectionId ? Number(rightConnectionId) : undefined)
        : api.projects.discoverJira(rightConnectionId ? Number(rightConnectionId) : undefined),
    enabled: isCreatingBridge && !manualMode && (!!rightConnectionId || rightConnections.length === 0),
    staleTime: 30_000,
  });

  // 5. Discover Issue Types for Side B
  const { data: rightTypesData, isLoading: loadingRightTypes } = useQuery({
    queryKey: ['discover-side-types', 'right', rightPlatform, rightProjectId, rightConnectionId],
    queryFn: () =>
      rightPlatform === 'ones'
        ? api.projects.discoverOnesTypes(rightProjectId, rightConnectionId ? Number(rightConnectionId) : undefined)
        : api.projects.discoverJiraTypes(rightProjectId, rightConnectionId ? Number(rightConnectionId) : undefined),
    enabled: !!rightProjectId && !manualMode,
  });

  // Normalize discovered projects & types for both platforms
  const normalizeProjects = (platform: SidePlatform, raw: any[]): { id: string; name: string; sub: string }[] => {
    if (platform === 'ones') {
      return (raw as OnesProject[]).map((p) => ({
        id: p.uuid,
        name: p.name,
        sub: `${p.uuid.slice(0, 8)}...`,
      }));
    }
    return (raw as JiraProject[]).map((p) => ({
      id: p.key,
      name: p.name,
      sub: p.key,
    }));
  };

  const normalizeTypes = (raw: WorkItemType[]): { value: string; label: string }[] =>
    raw.map((t) => ({
      value: (t.uuid || t.name) as string,
      label: t.name,
    }));

  const leftProjects = normalizeProjects(leftPlatform, leftProjectsData?.data || []);
  const rightProjects = normalizeProjects(rightPlatform, rightProjectsData?.data || []);
  const leftTypes = normalizeTypes(leftTypesData?.data || []);
  const rightTypes = normalizeTypes(rightTypesData?.data || []);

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
    setLeftPlatform('ones');
    setRightPlatform('jira');
    setLeftConnectionId(onesConnections.length === 1 ? onesConnections[0].id : '');
    setRightConnectionId(jiraConnections.length === 1 ? jiraConnections[0].id : '');
    setLeftProjectId('');
    setLeftIssueType('');
    setRightProjectId('');
    setRightIssueType('');
    setManualLeftName('');
    setManualLeftId('');
    setManualRightId('');
    setSyncDirection('both');
    setSyncTicketCreation(true);
  };

  const handleEstablishBridge = () => {
    let sideAId = leftProjectId;
    let sideAName = '';
    let sideBId = rightProjectId;

    if (manualMode) {
      sideAId = manualLeftId.trim();
      sideAName = manualLeftName.trim() || sideAId;
      sideBId = manualRightId.trim();
    } else {
      const pLeft = leftProjects.find((x) => x.id === leftProjectId);
      sideAName = pLeft ? pLeft.name : leftProjectId;
    }

    if (leftPlatform === 'jira') sideAId = sideAId.toUpperCase();
    if (rightPlatform === 'jira') sideBId = sideBId.toUpperCase();

    if (!sideAId || !sideBId) {
      toast({
        title: 'Missing required project',
        description: 'Please choose projects for both Side A and Side B.',
        variant: 'error',
      });
      return;
    }

    createBridgeMutation.mutate({
      source_platform: leftPlatform,
      target_platform: rightPlatform,
      ones_connection_id: leftConnectionId ? Number(leftConnectionId) : null,
      jira_connection_id: rightConnectionId ? Number(rightConnectionId) : null,
      ones_project_uuid: sideAId,
      ones_project_name: sideAName,
      jira_project_key: sideBId,
      ones_issue_type: leftIssueType || null,
      jira_issue_type: rightIssueType || null,
      direction: syncDirection,
      enabled: true,
      sync_ticket_creation: syncTicketCreation,
    });
  };

  const renderSidePanel = (side: 'left' | 'right') => {
    const isLeft = side === 'left';
    const platform = isLeft ? leftPlatform : rightPlatform;
    const setPlatform = (next: SidePlatform) => {
      if (isLeft) {
        setLeftPlatform(next);
        setLeftConnectionId('');
        setLeftProjectId('');
        setLeftIssueType('');
      } else {
        setRightPlatform(next);
        setRightConnectionId('');
        setRightProjectId('');
        setRightIssueType('');
      }
    };
    const connId = isLeft ? leftConnectionId : rightConnectionId;
    const setConnId = (val: number | '') => {
      if (isLeft) {
        setLeftConnectionId(val);
        setLeftProjectId('');
        setLeftIssueType('');
      } else {
        setRightConnectionId(val);
        setRightProjectId('');
        setRightIssueType('');
      }
    };
    const projId = isLeft ? leftProjectId : rightProjectId;
    const setProjId = (val: string) => {
      if (isLeft) {
        setLeftProjectId(val);
        setLeftIssueType('');
      } else {
        setRightProjectId(val);
        setRightIssueType('');
      }
    };
    const issueType = isLeft ? leftIssueType : rightIssueType;
    const setIssueType = isLeft ? setLeftIssueType : setRightIssueType;

    const conns = isLeft ? leftConnections : rightConnections;
    const projects = isLeft ? leftProjects : rightProjects;
    const types = isLeft ? leftTypes : rightTypes;
    const loadingProjs = isLeft ? loadingLeftProjects : loadingRightProjects;
    const loadingTypes = isLeft ? loadingLeftTypes : loadingRightTypes;
    const refetchProjs = isLeft ? refetchLeftProjects : refetchRightProjects;
    const projectsErr = (isLeft ? leftProjectsData : rightProjectsData) as any;

    const isOnes = platform === 'ones';
    const boxStyle = isOnes
      ? 'bg-purple-50/60 border-purple-200'
      : 'bg-sky-50/60 border-sky-200';
    const titleColor = isOnes ? 'text-purple-900' : 'text-sky-900';
    const dotColor = isOnes ? 'bg-purple-600' : 'bg-sky-600';
    const borderInput = isOnes
      ? 'border-purple-200 focus:ring-purple-500'
      : 'border-sky-200 focus:ring-sky-500';
    const linkColor = isOnes ? 'text-purple-600' : 'text-sky-600';

    return (
      <div className={`lg:col-span-5 border rounded-xl p-5 space-y-4 ${boxStyle}`}>
        {/* Top Row: Side Label + Platform Switcher */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className={`w-3 h-3 rounded-full inline-block ${dotColor}`} />
            <h3 className={`font-semibold text-sm ${titleColor}`}>
              {isLeft ? 'Side A (Source / Left)' : 'Side B (Target / Right)'}
            </h3>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg bg-white border border-gray-200 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setPlatform('ones')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  platform === 'ones'
                    ? 'bg-purple-600 text-white shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                ONES
              </button>
              <button
                type="button"
                onClick={() => setPlatform('jira')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  platform === 'jira'
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Jira
              </button>
            </div>

            {!manualMode && (
              <button
                type="button"
                onClick={() => refetchProjs()}
                disabled={loadingProjs}
                className={`text-xs flex items-center gap-1 hover:opacity-80 ${linkColor}`}
              >
                <RefreshCw className={`w-3 h-3 ${loadingProjs ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {/* Connection / Repository Selector */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className={`text-xs font-semibold flex items-center gap-1 ${titleColor}`}>
              <Server className={`w-3.5 h-3.5 ${linkColor}`} />
              {isOnes ? 'ONES Repository / Connection' : 'Jira Repository / Connection'}
            </label>
            <Link to="/connectors" className={`text-[11px] hover:underline ${linkColor}`}>
              + Add Connector
            </Link>
          </div>
          <select
            value={connId}
            onChange={(e) => setConnId(e.target.value ? Number(e.target.value) : '')}
            className={`w-full px-3 py-2 text-sm bg-white border rounded-lg focus:ring-2 focus:outline-none ${borderInput}`}
          >
            <option value="">
              {conns.length === 0
                ? `-- No ${isOnes ? 'ONES' : 'Jira'} Connectors (Add in Connectors) --`
                : `-- Select ${isOnes ? 'ONES' : 'Jira'} Repository --`}
            </option>
            {conns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.base_url})
              </option>
            ))}
          </select>
        </div>

        {!manualMode ? (
          <>
            <div>
              <label className={`block text-xs font-semibold mb-1 ${titleColor}`}>
                Select {isOnes ? 'ONES' : 'Jira'} Project
              </label>
              <select
                value={projId}
                onChange={(e) => setProjId(e.target.value)}
                disabled={!connId && conns.length > 0}
                className={`w-full px-3 py-2 text-sm bg-white border rounded-lg focus:ring-2 focus:outline-none disabled:bg-gray-100 disabled:text-gray-400 ${borderInput}`}
              >
                <option value="">
                  {!connId && conns.length > 0
                    ? '-- Select a Repository first --'
                    : `-- Choose ${isOnes ? 'ONES' : 'Jira'} Project --`}
                </option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sub})
                  </option>
                ))}
              </select>
              {projects.length === 0 && !loadingProjs && connId && (
                <p className="text-[11px] text-amber-700 mt-1">
                  {projectsErr?.error
                    ? `Error: ${projectsErr.error}`
                    : 'No projects returned for this connection. Check credentials or use manual mode.'}
                </p>
              )}
            </div>

            <div>
              <label className={`block text-xs font-semibold mb-1 ${titleColor}`}>
                {isOnes ? 'Work Item / Task Type' : 'Jira Issue Type'}
              </label>
              <select
                value={issueType}
                onChange={(e) => setIssueType(e.target.value)}
                disabled={!projId || loadingTypes}
                className={`w-full px-3 py-2 text-sm bg-white border rounded-lg focus:ring-2 focus:outline-none disabled:bg-gray-100 disabled:text-gray-400 ${borderInput}`}
              >
                <option value="">Any / Default Issue Type</option>
                {types.map((t) => (
                  <option key={t.value} value={isOnes ? t.value : t.label}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </>
        ) : (
          <>
            {isLeft && (
              <div>
                <label className={`block text-xs font-semibold mb-1 ${titleColor}`}>
                  Project Display Name
                </label>
                <input
                  type="text"
                  value={manualLeftName}
                  onChange={(e) => setManualLeftName(e.target.value)}
                  placeholder="e.g. Core Platform"
                  className={`w-full px-3 py-2 text-sm bg-white border rounded-lg ${borderInput}`}
                />
              </div>
            )}
            <div>
              <label className={`block text-xs font-semibold mb-1 ${titleColor}`}>
                {isOnes ? 'ONES Project UUID' : 'Jira Project Key'}
              </label>
              <input
                type="text"
                value={isLeft ? manualLeftId : manualRightId}
                onChange={(e) =>
                  isLeft
                    ? setManualLeftId(isOnes ? e.target.value : e.target.value.toUpperCase())
                    : setManualRightId(isOnes ? e.target.value : e.target.value.toUpperCase())
                }
                placeholder={isOnes ? 'UUID from ONES URL' : 'e.g. PROJ'}
                className={`w-full px-3 py-2 text-sm bg-white border rounded-lg font-mono text-xs ${borderInput}`}
              />
            </div>
          </>
        )}
      </div>
    );
  };

  const leftSideLabel = leftPlatform === 'ones' ? 'ONES' : 'Jira (Side A)';
  const rightSideLabel = rightPlatform === 'ones' ? 'ONES (Side B)' : 'Jira';

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <GitMerge className="w-6 h-6 text-indigo-600" />
            Connector Bridge (ONES ↔ Jira & Jira ↔ Jira)
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Pair any two connected repositories (ONES ↔ Jira or Jira ↔ Jira across Sandbox, Pre-Prod,
            or Prod), map their fields, and synchronize tickets.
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
            <div className="flex items-center justify-between w-full">
              <div>
                <CardTitle className="text-lg text-indigo-950 font-semibold flex items-center gap-2">
                  ⚡ New Connector Bridge Setup
                </CardTitle>
                <p className="text-xs text-indigo-700 mt-0.5">
                  Choose the platform (ONES or Jira) and repository on each side—supports ONES ↔
                  Jira and Jira ↔ Jira.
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
            {/* Two-Sided Platform, Connection, Project & Type Selector */}
            <div className="grid grid-cols-1 lg:grid-cols-11 gap-4 items-center">
              {renderSidePanel('left')}

              {/* Center Connection Indicator (1 col) */}
              <div className="lg:col-span-1 flex flex-col items-center justify-center py-2">
                <div className="w-10 h-10 rounded-full bg-indigo-100 border border-indigo-300 flex items-center justify-center text-indigo-700 shadow-sm">
                  {syncDirection === 'both' && <ArrowLeftRight className="w-5 h-5" />}
                  {syncDirection === 'ones_to_jira' && <ArrowRight className="w-5 h-5" />}
                  {syncDirection === 'jira_to_ones' && <ArrowLeft className="w-5 h-5" />}
                </div>
                <span className="text-[10px] uppercase font-bold text-indigo-600 mt-1">Bridge</span>
              </div>

              {renderSidePanel('right')}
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
                    {
                      value: 'ones_to_jira',
                      label: `→ ${leftSideLabel} to ${rightSideLabel}`,
                      desc: 'Side A is source',
                    },
                    {
                      value: 'jira_to_ones',
                      label: `← ${rightSideLabel} to ${leftSideLabel}`,
                      desc: 'Side B is source',
                    },
                  ].map((opt) => (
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
                      <div className="truncate">{opt.label}</div>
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
                    onChange={(e) => setSyncTicketCreation(e.target.checked)}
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
                      Automatically creates a corresponding twin issue in the target system whenever
                      a ticket is newly created.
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
                {createBridgeMutation.isPending
                  ? 'Establishing...'
                  : 'Establish Bridge & Configure Fields'}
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
                Repositories: {onesConnections.length} ONES, {jiraConnections.length} Jira
              </span>
            </div>
          )}
        </div>

        {loadingBridges || loadingConnections ? (
          <div className="p-12 text-center text-gray-400">Loading bridges and environments...</div>
        ) : bridges.length === 0 ? (
          <Card className="p-12 text-center border-dashed">
            <GitMerge className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <h3 className="text-sm font-semibold text-gray-700">
              No connector bridges established yet
            </h3>
            <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
              Connect any two ONES or Jira projects across Test, Pre-Prod, or Production
              environments to begin synchronizing issues, fields, and workflows.
            </p>
            <Button onClick={() => setIsCreatingBridge(true)} className="mt-4" size="sm">
              <Plus className="w-4 h-4 mr-1" /> Establish First Bridge
            </Button>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {bridges.map((b) => {
              const srcPlat = (b.source_platform || 'ones').toLowerCase();
              const tgtPlat = (b.target_platform || 'jira').toLowerCase();
              const leftIsOnes = srcPlat === 'ones';
              const rightIsOnes = tgtPlat === 'ones';
              const leftTag = leftIsOnes ? 'ONES' : 'Jira';
              const rightTag = rightIsOnes ? 'ONES' : 'Jira';

              return (
                <Card
                  key={b.id}
                  className="border-gray-200 hover:border-indigo-200 transition-all shadow-sm"
                >
                  <CardContent className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    {/* Left: Project Names & Issue Types */}
                    <div className="flex items-center gap-4 flex-1">
                      {/* Side A */}
                      <div
                        className={`p-3 rounded-lg border min-w-[220px] ${
                          leftIsOnes
                            ? 'bg-purple-50 border-purple-100'
                            : 'bg-sky-50 border-sky-100'
                        }`}
                      >
                        {b.ones_connection_name && (
                          <div
                            className={`text-[10px] font-semibold inline-flex items-center gap-1 px-1.5 py-0.5 rounded mb-1 ${
                              leftIsOnes
                                ? 'text-purple-700 bg-purple-200/60'
                                : 'text-sky-700 bg-sky-200/60'
                            }`}
                          >
                            <Server className="w-2.5 h-2.5" /> {leftTag}: {b.ones_connection_name}
                          </div>
                        )}
                        <div
                          className={`flex items-center gap-1.5 text-xs font-bold ${
                            leftIsOnes ? 'text-purple-900' : 'text-sky-900'
                          }`}
                        >
                          {leftIsOnes ? '🟣' : '🔵'} {b.ones_project_name}
                        </div>
                        <div
                          className={`text-[11px] mt-0.5 ${
                            leftIsOnes ? 'text-purple-700' : 'text-sky-700'
                          }`}
                        >
                          Type:{' '}
                          <span className="font-semibold">{b.ones_issue_type || 'All types'}</span>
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
                            ? `→ ${leftTag} to ${rightTag}`
                            : `← ${rightTag} to ${leftTag}`}
                        </span>
                        {b.sync_ticket_creation && (
                          <span className="text-[10px] text-emerald-600 font-medium">
                            ● Auto-creates tickets
                          </span>
                        )}
                      </div>

                      {/* Side B */}
                      <div
                        className={`p-3 rounded-lg border min-w-[220px] ${
                          rightIsOnes
                            ? 'bg-purple-50 border-purple-100'
                            : 'bg-sky-50 border-sky-100'
                        }`}
                      >
                        {b.jira_connection_name && (
                          <div
                            className={`text-[10px] font-semibold inline-flex items-center gap-1 px-1.5 py-0.5 rounded mb-1 ${
                              rightIsOnes
                                ? 'text-purple-700 bg-purple-200/60'
                                : 'text-sky-700 bg-sky-200/60'
                            }`}
                          >
                            <Server className="w-2.5 h-2.5" /> {rightTag}:{' '}
                            {b.jira_connection_name}
                          </div>
                        )}
                        <div
                          className={`flex items-center gap-1.5 text-xs font-bold ${
                            rightIsOnes ? 'text-purple-900' : 'text-sky-900'
                          }`}
                        >
                          {rightIsOnes ? '🟣' : '🔵'} Project: {b.jira_project_key}
                        </div>
                        <div
                          className={`text-[11px] mt-0.5 ${
                            rightIsOnes ? 'text-purple-700' : 'text-sky-700'
                          }`}
                        >
                          Type:{' '}
                          <span className="font-semibold">{b.jira_issue_type || 'All types'}</span>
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
                          if (
                            confirm(
                              'Delete this connector bridge? Existing tickets will remain intact.',
                            )
                          ) {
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
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
