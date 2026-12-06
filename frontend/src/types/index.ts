/**
 * src/types/index.ts
 * Central TypeScript type definitions for SyncHub.
 * All interfaces mirror the backend Pydantic/SQLAlchemy models.
 */

/* ── Enumerations ──────────────────────────────────────────────────────── */

export enum Direction {
  ONES_TO_JIRA = 'ones_to_jira',
  JIRA_TO_ONES = 'jira_to_ones',
  BIDIRECTIONAL = 'bidirectional',
}

export enum FieldType {
  TEXT = 'text',
  SELECT = 'select',
  MULTI_SELECT = 'multi_select',
  DATE = 'date',
  DATETIME = 'datetime',
  NUMBER = 'number',
  USER = 'user',
  BOOLEAN = 'boolean',
  URL = 'url',
  ATTACHMENT = 'attachment',
  RICH_TEXT = 'rich_text',
}

export enum SyncStatus {
  SUCCESS = 'success',
  FAILED = 'failed',
  SKIPPED = 'skipped',
  DLQ = 'dlq',
  PARTIAL = 'partial',
}

export enum EventSource {
  ONES = 'ones',
  JIRA = 'jira',
  POLL = 'poll',
  MANUAL = 'manual',
}

export enum ConflictResolution {
  ONES_WINS = 'ones_wins',
  JIRA_WINS = 'jira_wins',
  NEWEST_WINS = 'newest_wins',
  MANUAL = 'manual',
}

/* ── API Envelope ──────────────────────────────────────────────────────── */

export interface ApiResponse<T> {
  data: T;
  error: string | null;
  meta?: {
    total?: number;
    page?: number;
    page_size?: number;
    has_next?: boolean;
  };
}

/* ── Domain Models ─────────────────────────────────────────────────────── */

export enum PlatformType {
  ONES = 'ones',
  JIRA = 'jira',
}

export interface Connection {
  id: number;
  name: string;
  platform: PlatformType;
  base_url: string;
  username: string | null;
  team_uuid: string | null;
}

export interface ConnectionCreate {
  name: string;
  platform: PlatformType;
  base_url: string;
  username?: string;
  api_token: string;
  team_uuid?: string;
}

export interface ProjectPair {
  id: number;
  source_platform?: PlatformType | string;
  target_platform?: PlatformType | string;
  ones_project_id?: string;
  ones_project_uuid: string;
  ones_project_name: string;
  ones_issue_type?: string | null;
  ones_connection_id?: number | null;
  ones_connection_name?: string | null;
  jira_project_key: string;
  jira_project_name?: string;
  jira_issue_type?: string | null;
  jira_connection_id?: number | null;
  jira_connection_name?: string | null;
  direction: Direction | string;
  enabled: boolean;
  sync_ticket_creation?: boolean;
  created_at: string;
  updated_at: string;
  synced_count?: number;
  error_count?: number;
}

export interface ProjectPairCreate {
  source_platform?: PlatformType | string;
  target_platform?: PlatformType | string;
  ones_project_uuid: string;
  ones_project_name: string;
  jira_project_key: string;
  jira_project_name?: string;
  ones_issue_type?: string;
  jira_issue_type?: string;
  ones_connection_id?: number | null;
  jira_connection_id?: number | null;
  direction: Direction | string;
  enabled?: boolean;
  sync_ticket_creation?: boolean;
  ones_project_id?: string;
}

export interface OnesProject {
  uuid: string;
  name: string;
  status?: number;
  description?: string;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  project_type?: string;
  avatar_url?: string;
}

export interface WorkItemType {
  uuid?: string;
  id?: string;
  name: string;
  description?: string;
  subtask?: boolean;
}

export interface FieldOption {
  id?: string;
  uuid?: string;
  name: string;
  value: string;
}

export interface ActiveConnections {
  ones: {
    id: number | null;
    name: string;
    base_url: string;
    user_id: string;
    team_uuid: string;
    token_set: boolean;
  };
  jira: {
    id: number | null;
    name: string;
    base_url: string;
    email: string;
    token_set: boolean;
  };
}

export interface FieldTransformOptions {
  transform?: string;
  fallback_value?: string;
  prefix?: string;
  suffix?: string;
  max_length?: number;
}

export interface ProjectPairUpdate {
  ones_project_name?: string;
  jira_project_name?: string;
  direction?: Direction;
  enabled?: boolean;
}

export interface FieldMapping {
  id: number;
  project_pair_id: number;
  field_id?: string;
  label?: string;
  field_type?: string;
  ones_field?: string | null;
  ones_field_uuid: string;
  ones_field_label?: string;
  ones_field_type?: FieldType | string;
  jira_field?: string | null;
  jira_field_id: string;
  jira_field_label?: string;
  jira_field_type?: FieldType | string;
  direction: Direction | string;
  transform_fn?: string | null;
  enabled?: boolean;
  options?: any;
  created_at: string;
  updated_at?: string;
}

export interface FieldMappingCreate {
  ones_field_uuid: string;
  ones_field_label: string;
  ones_field_type: FieldType;
  jira_field_id: string;
  jira_field_label: string;
  jira_field_type: FieldType;
  direction: Direction;
  transform_fn?: string;
}

export interface FieldMappingUpdate {
  direction?: Direction;
  transform_fn?: string | null;
}

export interface ValueMapping {
  id: number;
  field_mapping_id: number;
  ones_value: string;
  jira_value: string;
  created_at: string;
  updated_at: string;
}

export interface ValueMappingCreate {
  ones_value: string;
  jira_value: string;
}

export interface UserMapping {
  id: number;
  ones_user_id: string;
  ones_username: string;
  ones_email: string;
  jira_account_id: string;
  jira_display_name: string;
  jira_email: string;
  auto_matched: boolean;
  verified: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserMappingCreate {
  ones_user_id: string;
  ones_username?: string;
  ones_email?: string;
  jira_account_id: string;
  jira_display_name?: string;
  jira_email?: string;
}

export interface TwinLink {
  id: number;
  ones_issue_uuid: string;
  jira_issue_key: string;
  project_pair_id: number;
  last_synced_at: string;
  ones_updated_at: string | null;
  jira_updated_at: string | null;
}

export interface SyncLog {
  id: number;
  event_id: string;
  source: EventSource | string;
  project_pair_id?: number | null;
  ones_issue_uuid?: string | null;
  jira_issue_key?: string | null;
  ones_id?: string | null;
  jira_key?: string | null;
  summary?: string | null;
  event_type?: string;
  status: SyncStatus | string;
  direction?: Direction | null;
  fields_synced?: string[];
  fields_skipped?: any;
  fields_ignored?: string[];
  error_message: string | null;
  retry_count?: number;
  duration_ms: number | null;
  payload?: any;
  created_at: string;
  updated_at?: string;
  project_pair?: ProjectPair;
}

export interface DLQItem {
  id: number;
  event_id: string;
  source: EventSource;
  payload: Record<string, unknown>;
  failure_reason: string;
  error_detail: string | null;
  retry_count: number;
  last_retry_at: string | null;
  resolved: boolean;
  resolved_at: string | null;
  created_at: string;
}

/* ── Discovery Types ───────────────────────────────────────────────────── */

export interface OnesField {
  uuid: string;
  name: string;
  type: string;
  field_type: FieldType;
  aliases: string[];
}

export interface JiraField {
  id: string;
  name: string;
  schema_type: string;
  field_type: FieldType;
  custom: boolean;
  clauseNames: string[];
}

/* ── Statistics ────────────────────────────────────────────────────────── */

export interface OverviewStats {
  synced_today: number;
  errors_today: number;
  pending: number;
  dlq_items: number;
  total_projects: number;
  active_projects: number;
  total_mappings: number;
  last_sync_at: string | null;
  success_rate?: number;
  total_twin_links?: number;
  total_today?: number;
  synced_all_time?: number;
  errors_all_time?: number;
  total_all_time?: number;
  success_rate_all_time?: number;
}

export interface TimeseriesPoint {
  timestamp: string;
  success: number;
  errors: number;
  skipped: number;
}

export interface FieldError {
  field_label: string;
  error_count: number;
  last_seen: string;
}

/* ── Config ────────────────────────────────────────────────────────────── */

export interface OnesConfig {
  base_url: string;
  auth_token: string; // masked on read
  user_id: string;
  org_id: string;
}

export interface JiraConfig {
  domain: string;
  email: string;
  api_token: string; // masked on read
}

export interface SyncConfig {
  poll_interval_seconds: number;
  conflict_resolution: ConflictResolution;
  attachment_max_size_mb: number;
  retry_max_attempts: number;
  retry_backoff_seconds: number;
}

export interface AppConfig {
  ones: OnesConfig;
  jira: JiraConfig;
  sync: SyncConfig;
  version: string;
  environment: string;
  gcp_project: string | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  latency_ms: number | null;
}

export interface AutoMatchResult {
  matched: number;
  unmatched_ones: number;
  unmatched_jira: number;
}

/* ── Pagination ────────────────────────────────────────────────────────── */

export interface PaginatedList<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  has_next: boolean;
}

export interface SyncLogFilters {
  source?: EventSource | 'all';
  status?: SyncStatus | 'all';
  project_pair_id?: number;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}

export interface DLQFilters {
  resolved?: boolean;
  page?: number;
  page_size?: number;
}

/* ── Live Integration Diagnostics & Status ────────────────────────────── */

export interface SystemMethodInfo {
  platform: string;
  host: string;
  project_name?: string;
  project_uuid?: string;
  project_key?: string;
  issue_type?: string | null;
  push_method: string;
  push_endpoint: string;
  push_events: string;
  polling_method: string;
  polling_endpoint: string;
  polling_query: string;
  status: string;
}

export interface TicketCheckSummary {
  id: number;
  event_id: string;
  occurred_at: string | null;
  source: string;
  event_type: string;
  status: 'success' | 'failed' | 'pending' | 'skipped';
  ticket_id: string;
  ones_id: string | null;
  jira_key: string | null;
  summary: string | null;
  error_message: string | null;
  duration_ms: number | null;
}

export interface PollingStatusInfo {
  ones_last_polled_at: string | null;
  ones_last_event_count: number;
  jira_last_polled_at: string | null;
  jira_last_event_count: number;
  last_poll_run_at: string | null;
}

export interface ProjectSyncStatus {
  project_pair: ProjectPair;
  methods: {
    sync_mode: string;
    description: string;
    direction: string;
    sync_ticket_creation: boolean;
    ones: SystemMethodInfo;
    jira: SystemMethodInfo;
  };
  last_checks: {
    ticket_creation: TicketCheckSummary | null;
    ticket_update: TicketCheckSummary | null;
    polling: PollingStatusInfo;
  };
  stats: {
    paired_twin_links: number;
  };
}

