/**
 * src/lib/api.ts
 * Centralised Axios client and typed API functions for SyncHub.
 *
 * Architecture:
 *   - Single Axios instance with /api base URL
 *   - Request interceptor: adds X-Request-ID header for distributed tracing
 *   - Response interceptor: unwraps { data, error, meta } envelope; throws on error
 *   - All functions return the inner `data` value (or throw ApiError)
 */

import axios, {
  type AxiosInstance,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';
import { generateRequestId } from '@/lib/utils';
import type {
  ApiResponse,
  AppConfig,
  AutoMatchResult,
  ConnectionTestResult,
  DLQFilters,
  DLQItem,
  FieldMapping,
  FieldMappingCreate,
  FieldMappingUpdate,
  JiraConfig,
  JiraField,
  OnesConfig,
  OnesField,
  OverviewStats,
  FieldError,
  ProjectPair,
  ProjectPairCreate,
  ProjectPairUpdate,
  SyncConfig,
  SyncLog,
  SyncLogFilters,
  TimeseriesPoint,
  UserMapping,
  UserMappingCreate,
  ValueMapping,
  ValueMappingCreate,
} from '@/types';

/* ── Custom Error ──────────────────────────────────────────────────────── */

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/* ── Axios Instance ────────────────────────────────────────────────────── */

const http: AxiosInstance = axios.create({
  baseURL: '/api',
  timeout: 30_000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

/* ── Request Interceptor: inject X-Request-ID ─────────────────────────── */

http.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  config.headers['X-Request-ID'] = generateRequestId();
  return config;
});

/* ── Response Interceptor: unwrap envelope ─────────────────────────────── */

http.interceptors.response.use(
  <T>(response: AxiosResponse<ApiResponse<T>>) => {
    // Pass through the full response so callers can access .data and .meta
    return response;
  },
  (error: unknown) => {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status ?? 0;
      const serverMessage =
        (error.response?.data as ApiResponse<unknown>)?.error ??
        error.message ??
        'Unknown error';
      throw new ApiError(status, serverMessage);
    }
    throw error;
  },
);

/**
 * Unwrap the axios response to return { data, meta }.
 */
async function unwrap<T>(
  promise: Promise<AxiosResponse<any>>,
): Promise<{ data: T; meta: ApiResponse<T>['meta'] }> {
  const response = await promise;
  const body = response.data;
  if (body && typeof body === 'object' && body.error) {
    throw new ApiError(response.status, body.error);
  }
  if (body && typeof body === 'object' && 'data' in body) {
    return { data: body.data, meta: body.meta };
  }
  return { data: body as T, meta: undefined };
}

/* ── Projects ──────────────────────────────────────────────────────────── */

export const projectsApi = {
  getProjects: async (): Promise<ProjectPair[]> => {
    const { data } = await unwrap<ProjectPair[]>(http.get('/projects'));
    return data;
  },

  createProject: async (payload: ProjectPairCreate): Promise<ProjectPair> => {
    const { data } = await unwrap<ProjectPair>(http.post('/projects', payload));
    return data;
  },

  updateProject: async (id: number, payload: ProjectPairUpdate): Promise<ProjectPair> => {
    const { data } = await unwrap<ProjectPair>(http.patch(`/projects/${id}`, payload));
    return data;
  },

  deleteProject: async (id: number): Promise<void> => {
    await unwrap<null>(http.delete(`/projects/${id}`));
  },

  toggleProject: async (id: number, enabled: boolean): Promise<ProjectPair> => {
    const { data } = await unwrap<ProjectPair>(
      http.patch(`/projects/${id}`, { enabled }),
    );
    return data;
  },
};

/* ── Field Mappings ────────────────────────────────────────────────────── */

export const fieldMappingsApi = {
  getFields: async (projectId: number): Promise<FieldMapping[]> => {
    const { data } = await unwrap<FieldMapping[]>(
      http.get(`/projects/${projectId}/field-mappings`),
    );
    return data;
  },

  createField: async (
    projectId: number,
    payload: FieldMappingCreate,
  ): Promise<FieldMapping> => {
    const { data } = await unwrap<FieldMapping>(
      http.post(`/projects/${projectId}/field-mappings`, payload),
    );
    return data;
  },

  updateField: async (
    projectId: number,
    fieldId: number,
    payload: FieldMappingUpdate,
  ): Promise<FieldMapping> => {
    const { data } = await unwrap<FieldMapping>(
      http.patch(`/projects/${projectId}/field-mappings/${fieldId}`, payload),
    );
    return data;
  },

  deleteField: async (projectId: number, fieldId: number): Promise<void> => {
    await unwrap<null>(http.delete(`/projects/${projectId}/field-mappings/${fieldId}`));
  },

  discoverOnesFields: async (projectId: number): Promise<OnesField[]> => {
    const { data } = await unwrap<OnesField[]>(
      http.post(`/projects/${projectId}/discover/ones-fields`),
    );
    return data;
  },

  discoverJiraFields: async (projectId: number): Promise<JiraField[]> => {
    const { data } = await unwrap<JiraField[]>(
      http.post(`/projects/${projectId}/discover/jira-fields`),
    );
    return data;
  },
};

/* ── Value Mappings ────────────────────────────────────────────────────── */

export const valueMappingsApi = {
  getValues: async (fieldMappingId: number): Promise<ValueMapping[]> => {
    const { data } = await unwrap<ValueMapping[]>(
      http.get(`/field-mappings/${fieldMappingId}/value-mappings`),
    );
    return data;
  },

  createValue: async (
    fieldMappingId: number,
    payload: ValueMappingCreate,
  ): Promise<ValueMapping> => {
    const { data } = await unwrap<ValueMapping>(
      http.post(`/field-mappings/${fieldMappingId}/value-mappings`, payload),
    );
    return data;
  },

  updateValue: async (
    fieldMappingId: number,
    valueId: number,
    payload: Partial<ValueMappingCreate>,
  ): Promise<ValueMapping> => {
    const { data } = await unwrap<ValueMapping>(
      http.patch(`/field-mappings/${fieldMappingId}/value-mappings/${valueId}`, payload),
    );
    return data;
  },

  deleteValue: async (fieldMappingId: number, valueId: number): Promise<void> => {
    await unwrap<null>(
      http.delete(`/field-mappings/${fieldMappingId}/value-mappings/${valueId}`),
    );
  },

  discoverOnesValues: async (
    projectId: number,
    fieldUuid: string,
  ): Promise<string[]> => {
    const { data } = await unwrap<string[]>(
      http.post(`/projects/${projectId}/discover/ones-values`, { field_uuid: fieldUuid }),
    );
    return data;
  },

  discoverJiraValues: async (
    projectId: number,
    fieldId: string,
  ): Promise<string[]> => {
    const { data } = await unwrap<string[]>(
      http.post(`/projects/${projectId}/discover/jira-values`, { field_id: fieldId }),
    );
    return data;
  },
};

/* ── User Mappings ─────────────────────────────────────────────────────── */

export const userMappingsApi = {
  getUsers: async (): Promise<UserMapping[]> => {
    const { data } = await unwrap<UserMapping[]>(http.get('/user-mappings'));
    return data;
  },

  createUser: async (payload: UserMappingCreate): Promise<UserMapping> => {
    const { data } = await unwrap<UserMapping>(http.post('/user-mappings', payload));
    return data;
  },

  updateUser: async (
    id: number,
    payload: Partial<UserMappingCreate & { verified: boolean }>,
  ): Promise<UserMapping> => {
    const { data } = await unwrap<UserMapping>(http.patch(`/user-mappings/${id}`, payload));
    return data;
  },

  deleteUser: async (id: number): Promise<void> => {
    await unwrap<null>(http.delete(`/user-mappings/${id}`));
  },

  autoMatchUsers: async (): Promise<AutoMatchResult> => {
    const { data } = await unwrap<AutoMatchResult>(
      http.post('/user-mappings/auto-match'),
    );
    return data;
  },
};

/* ── Sync Logs ─────────────────────────────────────────────────────────── */

export const syncLogsApi = {
  getLogs: async (
    filters: SyncLogFilters = {},
  ): Promise<{ data: SyncLog[]; meta: ApiResponse<SyncLog[]>['meta'] }> => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== 'all') params.set(k, String(v));
    });
    const result = await unwrap<SyncLog[]>(http.get(`/sync-logs?${params}`));
    return result;
  },

  getLog: async (id: number): Promise<SyncLog> => {
    const { data } = await unwrap<SyncLog>(http.get(`/sync-logs/${id}`));
    return data;
  },
};

/* ── Dead Letter Queue ─────────────────────────────────────────────────── */

export const dlqApi = {
  getDLQ: async (
    filters: DLQFilters = {},
  ): Promise<{ data: DLQItem[]; meta: ApiResponse<DLQItem[]>['meta'] }> => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined) params.set(k, String(v));
    });
    const result = await unwrap<DLQItem[]>(http.get(`/dlq?${params}`));
    return result;
  },

  retryDLQItem: async (id: number): Promise<{ queued: boolean }> => {
    const { data } = await unwrap<{ queued: boolean }>(
      http.post(`/dlq/${id}/retry`),
    );
    return data;
  },

  resolveDLQItem: async (id: number): Promise<DLQItem> => {
    const { data } = await unwrap<DLQItem>(http.post(`/dlq/${id}/resolve`));
    return data;
  },
};

/* ── Statistics ────────────────────────────────────────────────────────── */

export const statsApi = {
  getOverview: async (): Promise<OverviewStats> => {
    const { data } = await unwrap<OverviewStats>(http.get('/stats/overview'));
    return data;
  },

  getTimeseries: async (hours = 24): Promise<TimeseriesPoint[]> => {
    const { data } = await unwrap<TimeseriesPoint[]>(
      http.get(`/stats/timeseries?hours=${hours}`),
    );
    return data;
  },

  getFieldErrors: async (limit = 5): Promise<FieldError[]> => {
    const { data } = await unwrap<FieldError[]>(
      http.get(`/stats/field-errors?limit=${limit}`),
    );
    return data;
  },
};

/* ── Configuration ─────────────────────────────────────────────────────── */

export const configApi = {
  getConfig: async (): Promise<AppConfig> => {
    const { data } = await unwrap<AppConfig>(http.get('/config'));
    return data;
  },

  updateOnesConfig: async (payload: Partial<OnesConfig>): Promise<OnesConfig> => {
    const { data } = await unwrap<OnesConfig>(http.patch('/config/ones', payload));
    return data;
  },

  updateJiraConfig: async (payload: Partial<JiraConfig>): Promise<JiraConfig> => {
    const { data } = await unwrap<JiraConfig>(http.patch('/config/jira', payload));
    return data;
  },

  updateSyncConfig: async (payload: Partial<SyncConfig>): Promise<SyncConfig> => {
    const { data } = await unwrap<SyncConfig>(http.patch('/config/sync', payload));
    return data;
  },

  testOnesConnection: async (): Promise<ConnectionTestResult> => {
    const { data } = await unwrap<ConnectionTestResult>(
      http.post('/config/ones/test'),
    );
    return data;
  },

  testJiraConnection: async (): Promise<ConnectionTestResult> => {
    const { data } = await unwrap<ConnectionTestResult>(
      http.post('/config/jira/test'),
    );
    return data;
  },
};

export default http;

// Re-export unified api object so pages can do:
//   import { api } from '@/lib/api'
export { api } from '@/lib/apiClient';
