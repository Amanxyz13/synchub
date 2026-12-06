/**
 * frontend/src/pages/FieldMapperPage.tsx
 * ----------------------------------------
 * Side-by-Side Visual Field Mapper & Transformation Manager.
 *
 * Layout:
 *   - Left Column: ONES Fields with search and type badges
 *   - Center Column: Interactive Connect & Sync Controller + Active Mappings List
 *   - Right Column: Jira Fields with search and custom badges
 *   - Transformation Window Modal: Cast numeric types (float/double), date, fallbacks
 *   - Option Value Mapper (Planview Hub style): Maps dropdown choices from live APIs
 */

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  RefreshCw,
  Plus,
  Trash2,
  Sliders,
  Search,
  CheckCircle2,
  AlertTriangle,
  Layers,
  Sparkles,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { ValueMapPanel } from '@/components/ValueMapPanel';
import { useToast } from '@/components/ui/Toast';
import type { FieldMapping, FieldTransformOptions } from '@/types';

const FIELD_TYPES = [
  { value: 'text', label: 'Text' },
  { value: 'rich_text', label: 'Rich Text (HTML/ADF)' },
  { value: 'status', label: 'Status (Transitions)' },
  { value: 'select', label: 'Single Select' },
  { value: 'multiselect', label: 'Multi Select' },
  { value: 'user', label: 'User / Person' },
  { value: 'date', label: 'Date' },
  { value: 'number', label: 'Number / Metric' },
  { value: 'attachment', label: 'Attachment' },
  { value: 'comment', label: 'Comment' },
];

const isDbPickerField = (f: any): boolean => {
  const customType = String(f?.schema?.custom || '').toLowerCase();
  return customType.includes('database-picker-cf');
};

type FieldCategory = 'text' | 'rich_text' | 'number' | 'date' | 'boolean' | 'select' | 'user';

function getFieldCategory(fm: FieldMapping | null): FieldCategory {
  if (!fm) return 'text';
  const typeStr = (
    fm.field_type ||
    fm.ones_field_type ||
    fm.jira_field_type ||
    ''
  ).toLowerCase();

  if (['number', 'float', 'integer', 'int', 'double', 'numeric'].includes(typeStr)) {
    return 'number';
  }
  if (['date', 'datetime', 'timestamp', 'time'].includes(typeStr)) {
    return 'date';
  }
  if (['boolean', 'bool'].includes(typeStr)) {
    return 'boolean';
  }
  if (['rich_text', 'richtext', 'rich_desc', 'html', 'adf'].includes(typeStr)) {
    return 'rich_text';
  }
  if (['select', 'multiselect', 'status', 'radio'].includes(typeStr)) {
    return 'select';
  }
  if (['user', 'person', 'member', 'assignee', 'reporter'].includes(typeStr)) {
    return 'user';
  }
  return 'text';
}

const TRANSFORM_OPTIONS_BY_CATEGORY: Record<
  FieldCategory,
  { value: string; label: string; desc: string }[]
> = {
  text: [
    { value: 'direct', label: 'Direct Pass-Through (Default)', desc: 'Sync string as-is with no modifications' },
    { value: 'trim', label: 'Trim Whitespace', desc: 'Remove leading and trailing spaces' },
    { value: 'capitalize', label: 'Title Case (Capitalize Words)', desc: 'Capitalize the first letter of each word' },
    { value: 'uppercase', label: 'UPPERCASE', desc: 'Convert all characters to capital letters' },
    { value: 'lowercase', label: 'lowercase', desc: 'Convert all characters to small letters' },
    { value: 'strip_html', label: 'Strip HTML Tags', desc: 'Remove rich text / HTML tags and sync clean plain text' },
  ],
  rich_text: [
    { value: 'direct', label: 'Native ADF ↔ HTML Format (Default)', desc: 'Translate between ONES HTML and Jira Atlassian Document Format' },
    { value: 'strip_html', label: 'Strip HTML to Plain Text', desc: 'Remove rich formatting tags and sync as plain string' },
    { value: 'trim', label: 'Trim Whitespace', desc: 'Remove leading and trailing spaces' },
  ],
  number: [
    { value: 'direct', label: 'Direct Pass-Through (Default)', desc: 'Pass numeric value as-is' },
    { value: 'float_to_double', label: 'Float ↔ Double', desc: 'Preserve full decimal precision between systems' },
    { value: 'float_to_int', label: 'Round to Integer', desc: 'Round float decimals to the nearest whole integer (e.g. 3.8 → 4)' },
    { value: 'int_to_float', label: 'Integer to Float (Decimal)', desc: 'Convert whole integer to decimal float (e.g. 5 → 5.0)' },
    { value: 'round_2_decimals', label: 'Round to 2 Decimal Places', desc: 'Format to 2 decimal places (e.g. 3.14159 → 3.14)' },
    { value: 'abs', label: 'Absolute Value', desc: 'Ensure number is always positive' },
  ],
  date: [
    { value: 'direct', label: 'Standard ISO 8601 Timestamp (Default)', desc: 'Full timestamp with date and time (e.g. 2026-11-05T08:55:00Z)' },
    { value: 'date_only', label: 'Date Only (YYYY-MM-DD)', desc: 'Extract and sync date part only, stripping time of day' },
    { value: 'ms_to_iso', label: 'Epoch Milliseconds → ISO Date', desc: 'Convert integer millisecond epoch to ISO string' },
    { value: 'iso_to_ms', label: 'ISO Date → Epoch Milliseconds', desc: 'Convert ISO string to integer epoch milliseconds' },
  ],
  boolean: [
    { value: 'direct', label: 'Direct Boolean (Default)', desc: 'Pass true/false as-is' },
    { value: 'invert', label: 'Invert / NOT', desc: 'Flip value: true becomes false, false becomes true' },
    { value: 'yes_no_to_bool', label: 'Parse "Yes"/"No" / "1"/"0" to Boolean', desc: 'Convert truthy string labels to boolean true/false' },
  ],
  select: [
    { value: 'direct', label: 'Mapped via Option Value Mapper', desc: 'Option choices are mapped using the Option Value Mapper' },
  ],
  user: [
    { value: 'direct', label: 'Reconciled via User Mapping', desc: 'Users are matched between ONES UUIDs and Jira Account IDs' },
  ],
};

const FALLOUT_PRESETS_BY_CATEGORY: Record<
  FieldCategory,
  { label: string; value: string }[]
> = {
  text: [
    { label: 'Same as Title / Summary', value: '[SOURCE_SUMMARY]' },
    { label: 'N/A', value: 'N/A' },
    { label: 'None', value: 'None' },
    { label: 'Unspecified', value: 'Unspecified' },
    { label: '[No Summary]', value: '[No Summary Provided]' },
    { label: 'TBD', value: 'TBD' },
  ],
  rich_text: [
    { label: 'Same as Title / Summary', value: '[SOURCE_SUMMARY]' },
    { label: 'No description provided', value: '<p>No description provided.</p>' },
    { label: 'N/A', value: 'N/A' },
    { label: 'None', value: 'None' },
  ],
  number: [
    { label: '0', value: '0' },
    { label: '0.0', value: '0.0' },
    { label: '-1', value: '-1' },
    { label: '100', value: '100' },
  ],
  date: [
    { label: 'Current Timestamp [NOW]', value: '[CURRENT_TIMESTAMP]' },
    { label: 'Epoch 1970', value: '1970-01-01T00:00:00Z' },
  ],
  boolean: [
    { label: 'false', value: 'false' },
    { label: 'true', value: 'true' },
  ],
  select: [
    { label: 'Default', value: 'Default' },
    { label: 'None', value: 'None' },
    { label: 'N/A', value: 'N/A' },
  ],
  user: [
    { label: 'Unassigned', value: '' },
  ],
};

const FIELD_TYPE_COLORS: Record<string, string> = {
  text: 'bg-gray-100 text-gray-700 border-gray-200',
  rich_text: 'bg-blue-50 text-blue-700 border-blue-200',
  status: 'bg-purple-50 text-purple-700 border-purple-200',
  select: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  multiselect: 'bg-teal-50 text-teal-700 border-teal-200',
  user: 'bg-amber-50 text-amber-700 border-amber-200',
  date: 'bg-yellow-50 text-yellow-700 border-yellow-200',
  number: 'bg-rose-50 text-rose-700 border-rose-200',
  attachment: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  comment: 'bg-pink-50 text-pink-700 border-pink-200',
};

export default function FieldMapperPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const projectId = Number(id);

  // Search Filters
  const [onesSearch, setOnesSearch] = useState('');
  const [jiraSearch, setJiraSearch] = useState('');
  const [hideMapped, setHideMapped] = useState(false);
  const [onesLimit, setOnesLimit] = useState(150);
  const [jiraLimit, setJiraLimit] = useState(150);

  // Active Selection for Mapping
  const [mappingMode, setMappingMode] = useState<'pair' | 'default'>('pair');
  const [defaultTargetSide, setDefaultTargetSide] = useState<'a' | 'b'>('b');
  const [defaultRuleValue, setDefaultRuleValue] = useState('');
  const [selectedOnesField, setSelectedOnesField] = useState<any | null>(null);
  const [selectedJiraField, setSelectedJiraField] = useState<any | null>(null);
  const [mappingDirection, setMappingDirection] = useState<'both' | 'ones_to_jira' | 'jira_to_ones'>('both');
  const [mappingType, setMappingType] = useState('text');

  // Modal States
  const [optionPanelField, setOptionPanelField] = useState<FieldMapping | null>(null);
  const [transformModalField, setTransformModalField] = useState<FieldMapping | null>(null);
  const [transformForm, setTransformForm] = useState<FieldTransformOptions>({
    transform: 'direct',
    fallback_value: '',
    prefix: '',
    suffix: '',
  });

  // 1. Fetch Project Bridge Info
  const { data: projectData } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api.projects.getById(projectId),
  });
  const project = projectData?.data;
  const leftPlatform = (project?.source_platform || 'ones').toLowerCase();
  const rightPlatform = (project?.target_platform || 'jira').toLowerCase();
  const leftIsOnes = leftPlatform === 'ones';
  const rightIsOnes = rightPlatform === 'ones';

  // 2. Fetch Existing Field Mappings
  const { data: mappingsData, isLoading: loadingMappings } = useQuery({
    queryKey: ['field-mappings', projectId],
    queryFn: () => api.fieldMappings.getByProject(projectId),
  });
  const mappings: FieldMapping[] = mappingsData?.data || [];

  // 3. Discover Left (Side A) Fields Live
  const {
    data: onesFieldsData,
    refetch: refetchOnesFields,
    isFetching: fetchingOnes,
  } = useQuery({
    queryKey: ['side-a-fields', leftPlatform, project?.ones_project_uuid, project?.ones_connection_id],
    queryFn: () =>
      leftIsOnes
        ? api.fieldMappings.discoverOnesFields(project!.ones_project_uuid, project?.ones_connection_id)
        : api.fieldMappings.discoverJiraFields(project!.ones_project_uuid, project?.ones_connection_id),
    enabled: !!project?.ones_project_uuid,
  });
  const onesFields: any[] = (onesFieldsData?.data || []).map((f: any) => ({
    ...f,
    uuid: f.uuid || f.id,
  }));

  // 4. Discover Right (Side B) Fields Live
  const {
    data: jiraFieldsData,
    refetch: refetchJiraFields,
    isFetching: fetchingJira,
  } = useQuery({
    queryKey: ['side-b-fields', rightPlatform, project?.jira_project_key, project?.jira_connection_id],
    queryFn: () =>
      rightIsOnes
        ? api.fieldMappings.discoverOnesFields(project!.jira_project_key, project?.jira_connection_id)
        : api.fieldMappings.discoverJiraFields(project!.jira_project_key, project?.jira_connection_id),
    enabled: !!project?.jira_project_key,
  });
  const jiraFields: any[] = (jiraFieldsData?.data || []).map((f: any) => ({
    ...f,
    id: f.id || f.uuid,
  }));

  // Create Mapping Mutation
  const createMappingMutation = useMutation({
    mutationFn: (data: any) => api.fieldMappings.create(projectId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['field-mappings', projectId] });
      setSelectedOnesField(null);
      setSelectedJiraField(null);
      setDefaultRuleValue('');
      toast({ title: 'Field mapping saved', variant: 'success' });
    },
    onError: (err: any) => {
      toast({ title: 'Failed to connect field', description: err.message, variant: 'error' });
    },
  });

  // Delete Mapping Mutation
  const deleteMutation = useMutation({
    mutationFn: (fieldMappingId: number) => api.fieldMappings.delete(projectId, fieldMappingId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['field-mappings', projectId] });
      toast({ title: 'Field mapping disconnected', variant: 'success' });
    },
  });

  // Update Transformation Mutation (preserve system hints like jira_value_format)
  const updateTransformMutation = useMutation({
    mutationFn: ({ id, options }: { id: number; options: any }) =>
      api.fieldMappings.update(projectId, id, { options }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['field-mappings', projectId] });
      setTransformModalField(null);
      toast({ title: 'Transformation rules saved', variant: 'success' });
    },
    onError: (err: any) => {
      toast({ title: 'Failed to save transformations', description: err.message, variant: 'error' });
    },
  });

  // Handle Connecting Selected Fields OR Adding a Target Default Rule
  const handleConnectFields = () => {
    if (mappingMode === 'default') {
      const targetField = defaultTargetSide === 'a' ? selectedOnesField : selectedJiraField;
      if (!targetField || !defaultRuleValue.trim()) return;

      const rawId = targetField.uuid || targetField.id || targetField.name || 'default_field';
      const cleanId = String(rawId)
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 56);
      const fieldId = `default_${cleanId || Date.now()}`;

      const targetOptions: Record<string, any> = {
        transform: 'direct',
        fallback_value: defaultRuleValue.trim(),
      };
      if (isDbPickerField(targetField)) {
        targetOptions.jira_value_format = 'scalar';
      }

      createMappingMutation.mutate({
        field_id: fieldId,
        label:
          defaultTargetSide === 'a'
            ? `${targetField.name} (Side A Default)`
            : `${targetField.name} (Side B Default)`,
        ones_field: defaultTargetSide === 'a' ? targetField.name : null,
        ones_field_uuid: defaultTargetSide === 'a' ? (targetField.uuid || targetField.id) : null,
        jira_field: defaultTargetSide === 'b' ? targetField.name : null,
        jira_field_id: defaultTargetSide === 'b' ? (targetField.id || targetField.uuid) : null,
        field_type: mappingType,
        direction: defaultTargetSide === 'a' ? 'jira_to_ones' : 'ones_to_jira',
        options: targetOptions,
      });
      return;
    }

    if (!selectedOnesField || !selectedJiraField) return;

    const label = `${selectedOnesField.name} ↔ ${selectedJiraField.name}`;
    const rawId = selectedOnesField.uuid || selectedOnesField.name || selectedJiraField.id || 'field';
    const cleanId = rawId
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64);
    const fieldId = cleanId || `field_${Date.now()}`;

    const pairOptions: Record<string, any> = {
      transform: 'direct',
    };
    if (isDbPickerField(selectedJiraField) || isDbPickerField(selectedOnesField)) {
      pairOptions.jira_value_format = 'scalar';
    }

    createMappingMutation.mutate({
      field_id: fieldId,
      label,
      ones_field: selectedOnesField.name,
      ones_field_uuid: selectedOnesField.uuid,
      jira_field: selectedJiraField.name,
      jira_field_id: selectedJiraField.id,
      field_type: mappingType,
      direction: mappingDirection,
      options: pairOptions,
    });
  };

  // Open Transformation Window
  const openTransformWindow = (fm: FieldMapping) => {
    setTransformModalField(fm);
    const opts = (fm as any).options || {};
    setTransformForm({
      ...opts,
      transform: opts.transform || 'direct',
      fallback_value: opts.fallback_value || '',
      prefix: opts.prefix || '',
      suffix: opts.suffix || '',
      max_length: opts.max_length || undefined,
    });
  };

  // Mapped sets & lookup maps for visual indicators and duplicate-selection warnings
  const mappedOnesUuids = new Set(mappings.map((m: any) => m.ones_field_uuid).filter(Boolean));
  const mappedJiraIds = new Set(mappings.map((m: any) => m.jira_field_id).filter(Boolean));

  const mappingsByOnesUuid = mappings.reduce((acc: Record<string, any[]>, m: any) => {
    if (m.ones_field_uuid) {
      (acc[m.ones_field_uuid] ||= []).push(m);
    }
    return acc;
  }, {});

  const mappingsByJiraId = mappings.reduce((acc: Record<string, any[]>, m: any) => {
    if (m.jira_field_id) {
      (acc[m.jira_field_id] ||= []).push(m);
    }
    return acc;
  }, {});

  const selectedLeftExisting = selectedOnesField ? (mappingsByOnesUuid[selectedOnesField.uuid] || []) : [];
  const selectedRightExisting = selectedJiraField ? (mappingsByJiraId[selectedJiraField.id] || []) : [];
  const exactPairExists =
    mappingMode === 'pair' &&
    !!selectedOnesField &&
    !!selectedJiraField &&
    mappings.some(
      (m: any) =>
        m.ones_field_uuid === selectedOnesField.uuid && m.jira_field_id === selectedJiraField.id
    );
  const hasSelectionOverlap =
    mappingMode === 'pair'
      ? selectedLeftExisting.length > 0 || selectedRightExisting.length > 0
      : defaultTargetSide === 'a'
      ? selectedLeftExisting.length > 0
      : selectedRightExisting.length > 0;

  const handleSelectLeftField = (f: any) => {
    setSelectedOnesField(f);
    if (f.type && FIELD_TYPES.some(t => t.value === f.type)) {
      setMappingType(f.type);
    }
    const existing = mappingsByOnesUuid[f.uuid] || [];
    if (existing.length > 0) {
      const linkedNames = existing
        .map((m: any) => m.jira_field || m.options?.fallback_value || m.label)
        .join(', ');
      toast({
        title: `"${f.name}" is already mapped`,
        description: `Currently linked to: ${linkedNames}. Selecting it again will add another rule if you connect it.`,
        variant: 'warning',
      });
    }
  };

  const handleSelectRightField = (f: any) => {
    setSelectedJiraField(f);
    if (isDbPickerField(f) && (!selectedOnesField || mappingMode === 'default')) {
      setMappingType(String(f.schema?.type || '').toLowerCase() === 'array' ? 'multiselect' : 'select');
    }
    const existing = mappingsByJiraId[f.id] || [];
    if (existing.length > 0) {
      const linkedNames = existing
        .map((m: any) => m.ones_field || m.options?.fallback_value || m.label)
        .join(', ');
      toast({
        title: `"${f.name}" is already mapped`,
        description: `Currently linked to: ${linkedNames}. Selecting it again will add another rule if you connect it.`,
        variant: 'warning',
      });
    }
  };

  // Filtered lists
  const filteredOnes = onesFields.filter((f: any) => {
    if (hideMapped && mappedOnesUuids.has(f.uuid)) return false;
    if (!onesSearch.trim()) return true;
    return f.name.toLowerCase().includes(onesSearch.toLowerCase()) || f.type.toLowerCase().includes(onesSearch.toLowerCase());
  });

  const filteredJira = jiraFields.filter((f: any) => {
    if (hideMapped && mappedJiraIds.has(f.id)) return false;
    if (!jiraSearch.trim()) return true;
    return f.name.toLowerCase().includes(jiraSearch.toLowerCase()) || f.type.toLowerCase().includes(jiraSearch.toLowerCase());
  });

  // Smart Auto-Match Helper
  const handleAutoMatchStandard = () => {
    const pairsToMatch = [
      { onesRegex: /title|name|summary/i, jiraRegex: /summary/i, type: 'text' },
      { onesRegex: /description|desc/i, jiraRegex: /description/i, type: 'rich_text' },
      { onesRegex: /status/i, jiraRegex: /status/i, type: 'status' },
      { onesRegex: /priority/i, jiraRegex: /priority/i, type: 'select' },
      { onesRegex: /assignee|owner/i, jiraRegex: /assignee/i, type: 'user' },
      { onesRegex: /due.*date|deadline/i, jiraRegex: /due.*date/i, type: 'date' },
    ];

    let matched = 0;
    pairsToMatch.forEach(rule => {
      const oField = onesFields.find(o => rule.onesRegex.test(o.name) && !mappedOnesUuids.has(o.uuid));
      const jField = jiraFields.find(j => rule.jiraRegex.test(j.name) && !mappedJiraIds.has(j.id));

      if (oField && jField) {
        createMappingMutation.mutate({
          field_id: oField.name.toLowerCase().replace(/\s+/g, '_'),
          label: `${oField.name} ↔ ${jField.name}`,
          ones_field: oField.name,
          ones_field_uuid: oField.uuid,
          jira_field: jField.name,
          jira_field_id: jField.id,
          field_type: rule.type,
          direction: 'both',
        });
        matched++;
      }
    });

    if (matched > 0) {
      toast({ title: `Auto-connected ${matched} standard fields`, variant: 'success' });
    } else {
      toast({ title: 'No additional standard matching fields found', variant: 'info' });
    }
  };

  const isSelectOrStatus = (type: string) => ['select', 'multiselect', 'status'].includes(type);

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Top Breadcrumb & Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-gray-500 mb-1">
            <button onClick={() => navigate('/projects')} className="hover:text-gray-900 flex items-center gap-1 font-medium">
              <ChevronLeft className="w-3.5 h-3.5" /> Connector Bridges
            </button>
            <span>/</span>
            <span className="text-gray-800 font-semibold">
              {project ? (
                <span>
                  {project.ones_connection_name && (
                    <span className="text-purple-700 bg-purple-100 px-1.5 py-0.5 rounded text-[11px] mr-1.5 font-normal">
                      {project.ones_connection_name}
                    </span>
                  )}
                  {project.ones_project_name} ↔{' '}
                  {project.jira_connection_name && (
                    <span className="text-sky-700 bg-sky-100 px-1.5 py-0.5 rounded text-[11px] mr-1.5 font-normal">
                      {project.jira_connection_name}
                    </span>
                  )}
                  {project.jira_project_key}
                </span>
              ) : (
                'Field Mapper'
              )}
            </span>
          </div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <Layers className="w-6 h-6 text-indigo-600" />
            Side-by-Side Field Mapper & Transformation Window
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Pair fields side-by-side, configure type casting (e.g. float to double), and map dropdown choices.
          </p>
        </div>

        {/* Global Toolbar Actions */}
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
            <input
              type="checkbox"
              checked={hideMapped}
              onChange={e => setHideMapped(e.target.checked)}
              className="rounded text-indigo-600 focus:ring-indigo-500"
            />
            Hide already mapped
          </label>
          <Button
            size="sm"
            variant="outline"
            onClick={handleAutoMatchStandard}
            className="flex items-center gap-1.5 border-indigo-200 text-indigo-700 hover:bg-indigo-50 bg-white"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-600" /> Auto-Match Standard Fields
          </Button>
        </div>
      </div>

      {/* 3-Column Visual Canvas */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* ── LEFT COLUMN: ONES Fields (4 cols) ────────────────────────── */}
        <div className="lg:col-span-4 bg-white border border-purple-200 rounded-xl shadow-xs overflow-hidden flex flex-col h-[680px]">
          <div className="p-3.5 bg-purple-50/80 border-b border-purple-100 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs font-bold text-purple-950 uppercase tracking-wide">
                  {leftIsOnes ? '🟣 ONES Fields' : '🔵 Jira Fields (Side A)'} ({filteredOnes.length})
                </h2>
                {project?.ones_connection_name && (
                  <span className="text-[10px] font-semibold text-purple-700 bg-purple-200/60 px-1.5 py-0.2 rounded">
                    {project.ones_connection_name}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-purple-700">{project?.ones_project_name}</span>
            </div>
            <button
              onClick={() => refetchOnesFields()}
              disabled={fetchingOnes}
              className="text-purple-600 hover:text-purple-800 p-1 text-xs flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${fetchingOnes ? 'animate-spin' : ''}`} /> Discover
            </button>
          </div>

          <div className="p-2.5 border-b border-gray-100 bg-gray-50/50">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-gray-400" />
              <input
                type="text"
                value={onesSearch}
                onChange={e => setOnesSearch(e.target.value)}
                placeholder="Filter ONES fields..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-purple-400"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {filteredOnes.slice(0, onesLimit).map((f: any) => {
              const isSelected = selectedOnesField?.uuid === f.uuid;
              const isMapped = mappedOnesUuids.has(f.uuid);

              return (
                <div
                  key={f.uuid}
                  onClick={() => handleSelectLeftField(f)}
                  className={`p-2.5 rounded-lg border text-xs cursor-pointer transition-all flex items-center justify-between ${
                    isSelected
                      ? 'border-purple-600 bg-purple-50/80 shadow-xs ring-1 ring-purple-600 font-semibold text-purple-950'
                      : isMapped
                      ? 'border-emerald-200 bg-emerald-50/30 hover:border-emerald-300 text-gray-800'
                      : 'border-gray-100 hover:border-purple-200 hover:bg-purple-50/30 text-gray-800'
                  }`}
                >
                  <div className="flex items-center gap-2 truncate">
                    {isMapped && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                    <span className="truncate">{f.name}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isMapped && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold uppercase">
                        Mapped
                      </span>
                    )}
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border uppercase font-medium ${FIELD_TYPE_COLORS[f.type] || 'bg-gray-100 text-gray-600'}`}>
                      {f.type}
                    </span>
                  </div>
                </div>
              );
            })}
            {filteredOnes.length > onesLimit && (
              <div className="p-2 text-center text-xs text-gray-500 bg-gray-50 rounded border border-dashed border-gray-200 mt-2">
                Showing {onesLimit} of {filteredOnes.length} fields.{' '}
                <button
                  type="button"
                  onClick={() => setOnesLimit(prev => prev + 200)}
                  className="text-purple-600 hover:underline font-semibold"
                >
                  Load 200 more
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── CENTER COLUMN: Bridge & Connect Action (4 cols) ──────────── */}
        <div className="lg:col-span-4 space-y-4">
          {/* Connector Controller Card */}
          <Card className="border-indigo-200 shadow-sm bg-gradient-to-b from-indigo-50/40 to-white">
            <CardHeader className="pb-3 border-b border-indigo-100 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-xs font-bold uppercase tracking-wider text-indigo-950 flex items-center gap-2">
                  ⚡ {mappingMode === 'pair' ? 'Connect Field Pair' : 'Target Creation Default'}
                </CardTitle>
                <div className="inline-flex rounded-md border border-indigo-200 bg-white p-0.5 text-[10px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setMappingMode('pair')}
                    className={`px-2 py-0.5 rounded transition-colors ${
                      mappingMode === 'pair' ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    Pair Fields
                  </button>
                  <button
                    type="button"
                    onClick={() => setMappingMode('default')}
                    className={`px-2 py-0.5 rounded transition-colors ${
                      mappingMode === 'default' ? 'bg-amber-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    Target Default
                  </button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-3.5">
              {mappingMode === 'pair' ? (
                <>
                  {/* Proposed Mapping Display */}
                  <div className="p-3 bg-white border border-indigo-200 rounded-lg text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-purple-800 truncate max-w-[130px]">
                        {selectedOnesField ? selectedOnesField.name : `← Select ${leftIsOnes ? 'ONES' : 'Side A'} Field`}
                      </span>
                      <span className="text-gray-400 font-bold px-1">
                        {mappingDirection === 'both' ? '↔' : mappingDirection === 'ones_to_jira' ? '→' : '←'}
                      </span>
                      <span className="text-[11px] font-bold text-sky-800 truncate max-w-[130px] text-right">
                        {selectedJiraField ? selectedJiraField.name : `Select ${rightIsOnes ? 'ONES' : 'Side B'} Field →`}
                      </span>
                    </div>
                  </div>

                  {/* Sync Direction Radio Selector */}
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-700 mb-1">Sync Direction</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[
                        { value: 'both', label: '↔ Both' },
                        { value: 'ones_to_jira', label: `→ To ${rightIsOnes ? 'Side B' : 'Jira'}` },
                        { value: 'jira_to_ones', label: `← To ${leftIsOnes ? 'ONES' : 'Side A'}` },
                      ].map(d => (
                        <button
                          key={d.value}
                          type="button"
                          onClick={() => setMappingDirection(d.value as any)}
                          className={`py-1.5 text-center text-xs rounded border transition-colors ${
                            mappingDirection === d.value
                              ? 'border-indigo-600 bg-indigo-50 font-bold text-indigo-900'
                              : 'border-gray-200 hover:bg-gray-50 text-gray-600'
                          }`}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="p-2.5 bg-amber-50/70 border border-amber-200 rounded-lg text-[11px] text-amber-900 space-y-2">
                    <p>
                      Set a constant or fallback default for a required target field when creating
                      tickets with no matching source field.
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDefaultTargetSide('a')}
                        className={`py-1 rounded border font-semibold transition-colors ${
                          defaultTargetSide === 'a'
                            ? 'border-purple-600 bg-purple-600 text-white'
                            : 'border-gray-200 bg-white text-gray-700'
                        }`}
                      >
                        Side A ({leftIsOnes ? 'ONES' : 'Jira'})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDefaultTargetSide('b')}
                        className={`py-1 rounded border font-semibold transition-colors ${
                          defaultTargetSide === 'b'
                            ? 'border-sky-600 bg-sky-600 text-white'
                            : 'border-gray-200 bg-white text-gray-700'
                        }`}
                      >
                        Side B ({rightIsOnes ? 'ONES' : 'Jira'})
                      </button>
                    </div>
                  </div>

                  <div className="p-2.5 bg-white border border-indigo-200 rounded-lg text-xs">
                    <span className="text-[10px] uppercase font-bold text-gray-400 block">Target Field</span>
                    <span className="font-semibold text-gray-800">
                      {defaultTargetSide === 'a'
                        ? (selectedOnesField?.name || `← Click a ${leftIsOnes ? 'ONES' : 'Side A'} field on the left`)
                        : (selectedJiraField?.name || `Click a ${rightIsOnes ? 'ONES' : 'Side B'} field on the right →`)}
                    </span>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-gray-700 mb-1">
                      Creation Default Value (ID, Name, or Token)
                    </label>
                    <input
                      type="text"
                      value={defaultRuleValue}
                      onChange={e => setDefaultRuleValue(e.target.value)}
                      placeholder="e.g. [SOURCE_SUMMARY], 1, or Option Name"
                      className="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-amber-500 bg-white"
                    />
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {[
                        { label: 'Title / Summary', val: '[SOURCE_SUMMARY]' },
                        { label: 'Now', val: '[CURRENT_TIMESTAMP]' },
                      ].map(chip => (
                        <button
                          key={chip.val}
                          type="button"
                          onClick={() => setDefaultRuleValue(chip.val)}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100"
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* Logical Type Selector */}
              <div>
                <label className="block text-[11px] font-semibold text-gray-700 mb-1">Field Category Type</label>
                <select
                  value={mappingType}
                  onChange={e => setMappingType(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white"
                >
                  {FIELD_TYPES.map(t => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Already-Mapped Warning Banner */}
              {hasSelectionOverlap && (
                <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-lg text-[11px] text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">
                      {exactPairExists
                        ? 'This exact field pair is already connected.'
                        : 'One or more selected fields are already mapped.'}
                    </div>
                    <div className="text-amber-800">
                      {[...selectedLeftExisting, ...selectedRightExisting]
                        .filter((m, idx, arr) => arr.findIndex(x => x.id === m.id) === idx)
                        .map(m => m.label)
                        .join(' • ')}
                    </div>
                    <div className="text-[10px] text-amber-700">
                      You can still save if you want a duplicate/secondary rule.
                    </div>
                  </div>
                </div>
              )}

              <Button
                onClick={handleConnectFields}
                disabled={
                  createMappingMutation.isPending ||
                  (mappingMode === 'pair'
                    ? !selectedOnesField || !selectedJiraField
                    : !(defaultTargetSide === 'a' ? selectedOnesField : selectedJiraField) || !defaultRuleValue.trim())
                }
                className={`w-full text-white text-xs py-2 flex items-center justify-center gap-1.5 font-semibold ${
                  mappingMode === 'default' || hasSelectionOverlap
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                {createMappingMutation.isPending
                  ? 'Saving...'
                  : mappingMode === 'default'
                  ? (hasSelectionOverlap ? 'Add Another Default Rule' : 'Save Target Default Rule')
                  : exactPairExists
                  ? 'Connect Pair Again'
                  : hasSelectionOverlap
                  ? 'Add Extra Mapping'
                  : 'Connect Fields'}
              </Button>
            </CardContent>
          </Card>

          {/* Active Field Mappings List */}
          <Card className="border-gray-200 shadow-xs h-[390px] flex flex-col">
            <CardHeader className="py-3 px-4 border-b bg-gray-50/80 flex items-center justify-between">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-gray-700">
                Active Connections ({mappings.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-2 flex-1 overflow-y-auto space-y-2">
              {loadingMappings ? (
                <div className="text-center py-10 text-gray-400 text-xs">Loading mappings...</div>
              ) : mappings.length === 0 ? (
                <div className="text-center py-12 text-gray-400 text-xs border border-dashed rounded-lg">
                  No fields connected yet. Click a field on the left and right to link them.
                </div>
              ) : (
                mappings.map((fm: any) => (
                  <div
                    key={fm.id}
                    className="p-2.5 bg-gray-50/60 rounded-lg border border-gray-200 hover:border-indigo-200 transition-colors space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-purple-900 truncate max-w-[120px]">
                        {fm.ones_field || fm.ones_field_uuid || '(Default Rule)'}
                      </span>
                      <span className="text-[10px] text-gray-400 font-bold px-1">
                        {fm.direction === 'both' ? '↔' : fm.direction === 'ones_to_jira' ? '→' : '←'}
                      </span>
                      <span className="font-semibold text-sky-900 truncate max-w-[120px] text-right">
                        {fm.jira_field || fm.jira_field_id || '(Default Rule)'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-gray-100">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded border uppercase font-medium ${FIELD_TYPE_COLORS[fm.field_type] || 'bg-gray-100 text-gray-600'}`}>
                          {fm.field_type}
                        </span>
                        {fm.options?.fallback_value && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 bg-amber-50 text-amber-800 rounded border border-amber-200 font-mono truncate max-w-[110px]"
                            title={`Default/Fallback: ${fm.options.fallback_value}`}
                          >
                            default: {fm.options.fallback_value}
                          </span>
                        )}
                        {fm.options?.transform && fm.options.transform !== 'direct' && (
                          <span className="text-[10px] px-1 py-0.5 bg-indigo-50 text-indigo-700 rounded border border-indigo-200 font-mono">
                            {fm.options.transform}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        {/* Option / Dropdown Mapper Button */}
                        {isSelectOrStatus(fm.field_type) && (
                          <button
                            type="button"
                            onClick={() => setOptionPanelField(fm)}
                            className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200"
                            title="Map Dropdown Options"
                          >
                            Map Options
                          </button>
                        )}

                        {/* Transform Window Trigger */}
                        <button
                          type="button"
                          onClick={() => openTransformWindow(fm)}
                          className="text-gray-400 hover:text-gray-700 p-1 rounded"
                          title="Transform & Rules"
                        >
                          <Sliders className="w-3.5 h-3.5" />
                        </button>

                        {/* Delete Mapping */}
                        <button
                          type="button"
                          onClick={() => deleteMutation.mutate(fm.id)}
                          className="text-gray-400 hover:text-red-600 p-1 rounded"
                          title="Delete Connection"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>

        {/* ── RIGHT COLUMN: Jira Fields (4 cols) ───────────────────────── */}
        <div className="lg:col-span-4 bg-white border border-sky-200 rounded-xl shadow-xs overflow-hidden flex flex-col h-[680px]">
          <div className="p-3.5 bg-sky-50/80 border-b border-sky-100 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs font-bold text-sky-950 uppercase tracking-wide">
                  {rightIsOnes ? '🟣 ONES Fields (Side B)' : '🔵 Jira Fields'} ({filteredJira.length})
                </h2>
                {project?.jira_connection_name && (
                  <span className="text-[10px] font-semibold text-sky-700 bg-sky-200/60 px-1.5 py-0.2 rounded">
                    {project.jira_connection_name}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-sky-700">Project: {project?.jira_project_key}</span>
            </div>
            <button
              onClick={() => refetchJiraFields()}
              disabled={fetchingJira}
              className="text-sky-600 hover:text-sky-800 p-1 text-xs flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${fetchingJira ? 'animate-spin' : ''}`} /> Discover
            </button>
          </div>

          <div className="p-2.5 border-b border-gray-100 bg-gray-50/50">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-gray-400" />
              <input
                type="text"
                value={jiraSearch}
                onChange={e => setJiraSearch(e.target.value)}
                placeholder="Filter Jira fields..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-sky-400"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {filteredJira.slice(0, jiraLimit).map((f: any) => {
              const isSelected = selectedJiraField?.id === f.id;
              const isMapped = mappedJiraIds.has(f.id);

              return (
                <div
                  key={f.id}
                  onClick={() => handleSelectRightField(f)}
                  className={`p-2.5 rounded-lg border text-xs cursor-pointer transition-all flex items-center justify-between ${
                    isSelected
                      ? 'border-sky-600 bg-sky-50/80 shadow-xs ring-1 ring-sky-600 font-semibold text-sky-950'
                      : isMapped
                      ? 'border-emerald-200 bg-emerald-50/30 hover:border-emerald-300 text-gray-800'
                      : 'border-gray-100 hover:border-sky-200 hover:bg-sky-50/30 text-gray-800'
                  }`}
                >
                  <div className="flex items-center gap-2 truncate">
                    {isMapped && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                    <span className="truncate">{f.name}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isMapped && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold uppercase">
                        Mapped
                      </span>
                    )}
                    {isDbPickerField(f) && (
                      <span
                        className="text-[9px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold uppercase"
                        title="ScriptRunner DB Picker stores numeric row IDs (e.g. 287)"
                      >
                        DB Row ID
                      </span>
                    )}
                    {f.custom && <span className="text-[10px] text-sky-500 font-medium">custom</span>}
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border uppercase font-medium ${FIELD_TYPE_COLORS[f.type] || 'bg-gray-100 text-gray-600'}`}>
                      {f.type}
                    </span>
                  </div>
                </div>
              );
            })}
            {filteredJira.length > jiraLimit && (
              <div className="p-2 text-center text-xs text-gray-500 bg-gray-50 rounded border border-dashed border-gray-200 mt-2">
                Showing {jiraLimit} of {filteredJira.length} fields.{' '}
                <button
                  type="button"
                  onClick={() => setJiraLimit(prev => prev + 200)}
                  className="text-sky-600 hover:underline font-semibold"
                >
                  Load 200 more
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Transformation Window Modal ─────────────────────────────────── */}
      {transformModalField && (
        <Modal
          open={!!transformModalField}
          onClose={() => setTransformModalField(null)}
          title={`Transformation Window: ${transformModalField.label}`}
          footer={
            <div className="flex gap-2 justify-end">
              <Button variant="ghost" size="sm" onClick={() => setTransformModalField(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  updateTransformMutation.mutate({
                    id: transformModalField.id,
                    options: transformForm,
                  })
                }
                disabled={updateTransformMutation.isPending}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                {updateTransformMutation.isPending ? 'Saving...' : 'Save Transformations'}
              </Button>
            </div>
          }
        >
          {(() => {
            const fieldCategory = getFieldCategory(transformModalField);
            const transformOptions = TRANSFORM_OPTIONS_BY_CATEGORY[fieldCategory] || TRANSFORM_OPTIONS_BY_CATEGORY.text;
            const falloutPresets = FALLOUT_PRESETS_BY_CATEGORY[fieldCategory] || FALLOUT_PRESETS_BY_CATEGORY.text;
            const isTextOrRich = fieldCategory === 'text' || fieldCategory === 'rich_text';

            return (
              <div className="space-y-4 text-xs">
                {/* Field Context Banner */}
                <div className="p-2.5 bg-gray-50 border border-gray-200 rounded-lg flex items-center justify-between">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-gray-400">Connected Pair</span>
                    <p className="font-semibold text-gray-800 text-xs mt-0.5">
                      <span className="text-purple-700">{transformModalField.ones_field || transformModalField.field_id}</span>
                      <span className="text-gray-400 mx-1.5">↔</span>
                      <span className="text-sky-700">{transformModalField.jira_field || transformModalField.field_id}</span>
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] uppercase font-bold text-gray-400">Detected Type</span>
                    <div className="mt-0.5">
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase border ${FIELD_TYPE_COLORS[transformModalField.field_type || fieldCategory] || 'bg-gray-100 text-gray-700'}`}>
                        {transformModalField.field_type || fieldCategory}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 1. Relevant Transformation Dropdown based on type */}
                <div>
                  <label className="block font-semibold text-gray-800 mb-1">
                    {fieldCategory === 'text'
                      ? 'Text Transformation & Formatting'
                      : fieldCategory === 'number'
                      ? 'Numeric Conversion & Precision Casting'
                      : fieldCategory === 'date'
                      ? 'Date & Timestamp Conversion'
                      : fieldCategory === 'rich_text'
                      ? 'Rich Text Formatting (HTML ↔ ADF)'
                      : fieldCategory === 'boolean'
                      ? 'Boolean Logic Transformation'
                      : 'Transformation Rule'}
                  </label>
                  <select
                    value={transformForm.transform || 'direct'}
                    onChange={e => setTransformForm(p => ({ ...p, transform: e.target.value as any }))}
                    className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 bg-white"
                  >
                    {transformOptions.map(opt => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label} — {opt.desc}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 2. Fallout Protection / Default Fallback Value */}
                <div className="p-3 bg-amber-50/50 border border-amber-200/80 rounded-lg space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-amber-950 flex items-center gap-1.5">
                      <span>Fallout Default Value (Fallout Protection)</span>
                    </label>
                    {transformForm.fallback_value && (
                      <button
                        type="button"
                        onClick={() => setTransformForm(p => ({ ...p, fallback_value: '' }))}
                        className="text-[10px] text-amber-700 hover:text-amber-900 underline"
                      >
                        Clear fallback
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-amber-800/80 leading-normal">
                    If the source field is missing, null, or empty, send this default fallback value to prevent sync fallout or schema rejection.
                  </p>

                  {/* Preset Quick-Pick Chips */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[10px] font-bold text-amber-900/70 mr-1">Quick Presets:</span>
                    {falloutPresets.map(preset => {
                      const isSelected = transformForm.fallback_value === preset.value;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => setTransformForm(p => ({ ...p, fallback_value: preset.value }))}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium transition-all border ${
                            isSelected
                              ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                              : 'bg-white text-gray-700 border-gray-300 hover:bg-amber-100 hover:border-amber-300'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Custom Fallback Input */}
                  <input
                    type="text"
                    value={transformForm.fallback_value || ''}
                    onChange={e => setTransformForm(p => ({ ...p, fallback_value: e.target.value }))}
                    placeholder={
                      fieldCategory === 'number'
                        ? 'e.g. 0 or 0.0'
                        : fieldCategory === 'date'
                        ? 'e.g. [CURRENT_TIMESTAMP] or 2026-01-01'
                        : fieldCategory === 'boolean'
                        ? 'e.g. false or true'
                        : 'Custom fallback value (e.g. N/A, None)'
                    }
                    className="w-full px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {/* 3. Text Formatting (Prefix, Suffix, Max Length) - for Text/RichText */}
                {isTextOrRich && (
                  <div className="space-y-2 pt-1 border-t border-gray-100">
                    <span className="block font-semibold text-gray-700">Text Customization (Optional)</span>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-gray-500 text-[11px] mb-1">Prefix Text</label>
                        <input
                          type="text"
                          value={transformForm.prefix || ''}
                          onChange={e => setTransformForm(p => ({ ...p, prefix: e.target.value }))}
                          placeholder="e.g. [ONES] "
                          className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-gray-500 text-[11px] mb-1">Suffix Text</label>
                        <input
                          type="text"
                          value={transformForm.suffix || ''}
                          onChange={e => setTransformForm(p => ({ ...p, suffix: e.target.value }))}
                          placeholder="e.g.  (synced)"
                          className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 bg-white"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-gray-500 text-[11px] mb-1">
                        Max Length Truncation (Characters)
                      </label>
                      <input
                        type="number"
                        value={transformForm.max_length || ''}
                        onChange={e =>
                          setTransformForm(p => ({
                            ...p,
                            max_length: e.target.value ? parseInt(e.target.value, 10) : undefined,
                          }))
                        }
                        placeholder="e.g. 255 (leave empty for unlimited)"
                        className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 bg-white"
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </Modal>
      )}

      {/* ── Planview Hub Option Mapper Slide-In Panel ────────────────────── */}
      {optionPanelField && project && (
        <ValueMapPanel
          fieldMapping={optionPanelField}
          sourcePlatform={leftPlatform}
          targetPlatform={rightPlatform}
          onesProjectUuid={project.ones_project_uuid}
          jiraProjectKey={project.jira_project_key}
          onesIssueType={project.ones_issue_type}
          jiraIssueType={project.jira_issue_type}
          onesConnectionId={project.ones_connection_id}
          jiraConnectionId={project.jira_connection_id}
          onClose={() => setOptionPanelField(null)}
        />
      )}
    </div>
  );
}
