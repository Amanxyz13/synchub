/**
 * src/lib/apiClient.ts
 * ---------------------
 * Unified `api` object used by all pages.
 * Wraps the individual API modules with a consistent interface.
 *
 * Usage in pages:
 *   import { api } from '@/lib/api';
 *   const data = await api.projects.getAll();
 */

import axios from 'axios';

const http = axios.create({
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
});

// Add request ID for tracing
http.interceptors.request.use((config) => {
  config.headers['X-Request-ID'] = crypto.randomUUID();
  return config;
});

// Unwrap { data, error } envelope and throw on error
http.interceptors.response.use(
  (response) => response,
  (error) => {
    const message = error.response?.data?.error || error.response?.data?.detail || error.message;
    throw new Error(message);
  }
);

const get = (url: string, params?: object) => http.get(url, { params }).then(r => r.data);
const post = (url: string, data?: object) => http.post(url, data).then(r => r.data);
const put = (url: string, data?: object) => http.put(url, data).then(r => r.data);
const del = (url: string) => http.delete(url).then(r => r.data);

export const api = {
  projects: {
    getAll: () => get('/projects'),
    getById: (id: number) => get(`/projects/${id}`),
    getStatus: (id: number) => get(`/projects/${id}/status`),
    create: (data: object) => post('/projects', data),
    update: (id: number, data: object) => put(`/projects/${id}`, data),
    delete: (id: number) => del(`/projects/${id}`),
    toggle: (id: number) => post(`/projects/${id}/toggle`),
    discoverOnes: (connectionId?: number | null) =>
      get('/projects/discover/ones', connectionId ? { connection_id: connectionId } : undefined),
    discoverOnesTypes: (uuid: string, connectionId?: number | null) =>
      get(`/projects/discover/ones/${uuid}/types`, connectionId ? { connection_id: connectionId } : undefined),
    discoverJira: (connectionId?: number | null) =>
      get('/projects/discover/jira', connectionId ? { connection_id: connectionId } : undefined),
    discoverJiraTypes: (key: string, connectionId?: number | null) =>
      get(`/projects/discover/jira/${key}/types`, connectionId ? { connection_id: connectionId } : undefined),
  },

  fieldMappings: {
    getByProject: (projectId: number) => get(`/projects/${projectId}/fields`),
    create: (projectId: number, data: object) => post(`/projects/${projectId}/fields`, data),
    update: (projectId: number, id: number, data: object) => put(`/projects/${projectId}/fields/${id}`, data),
    delete: (projectId: number, id: number) => del(`/projects/${projectId}/fields/${id}`),
    discoverOnesFields: (projectUuid: string, connectionId?: number | null) =>
      get(`/discover/ones-fields/${projectUuid}`, connectionId ? { connection_id: connectionId } : undefined),
    discoverJiraFields: (projectKey: string, connectionId?: number | null) =>
      get(`/discover/jira-fields/${projectKey}`, connectionId ? { connection_id: connectionId } : undefined),
    discoverOnesFieldOptions: (
      projectUuid: string,
      fieldUuid: string,
      connectionId?: number | null,
      issueType?: string | null,
    ) =>
      get('/discover/field-options/ones', {
        project_uuid: projectUuid,
        field_uuid: fieldUuid,
        ...(connectionId ? { connection_id: connectionId } : {}),
        ...(issueType ? { issue_type: issueType } : {}),
      }),
    discoverJiraFieldOptions: (projectKey: string, fieldId: string, connectionId?: number | null) =>
      get('/discover/field-options/jira', {
        project_key: projectKey,
        field_id: fieldId,
        ...(connectionId ? { connection_id: connectionId } : {}),
      }),
  },

  valueMappings: {
    getByField: (fieldMappingId: number) => get(`/fields/${fieldMappingId}/values`),
    create: (fieldMappingId: number, data: object) => post(`/fields/${fieldMappingId}/values`, data),
    delete: (fieldMappingId: number, valueId: number) => del(`/fields/${fieldMappingId}/values/${valueId}`),
  },

  userMappings: {
    getAll: () => get('/users'),
    create: (data: object) => post('/users', data),
    update: (id: number, data: object) => put(`/users/${id}`, data),
    delete: (id: number) => del(`/users/${id}`),
    autoMatch: () => post('/users/auto-match'),
  },

  syncLogs: {
    getAll: (params: object) => get('/logs', params),
    getById: (id: number) => get(`/logs/${id}`),
    getSummary: (params?: object) => get('/logs/summary', params),
    retry: (id: number) => post(`/logs/${id}/retry`),
    retryAllFailed: () => post('/logs/retry-all-failed'),
  },

  dlq: {
    getAll: (params: object) => get('/dlq', params),
    retry: (id: number) => post(`/dlq/${id}/retry`),
    resolve: (id: number) => post(`/dlq/${id}/resolve`),
  },

  stats: {
    getOverview: () => get('/stats/overview'),
    getTimeseries: (hours = 24) => get('/stats/timeseries', { hours }),
    getFieldErrors: () => get('/stats/field-errors'),
    getRecentEvents: (limit = 10) => get('/stats/recent-events', { limit }),
  },

  config: {
    get: () => get('/config'),
    updateOnes: (data: object) => post('/config/ones', data),
    updateJira: (data: object) => post('/config/jira', data),
    testOnes: () => post('/config/test/ones'),
    testJira: () => post('/config/test/jira'),
    reload: () => post('/config/reload'),
  },

  sync: {
    poll: (params?: { sync?: boolean; lookback_minutes?: number }) => get('/sync/poll', params),
  },

  connections: {
    getActive: () => get('/connections/active'),
    saveOnes: (data: object) => post('/connections/ones', data),
    saveJira: (data: object) => post('/connections/jira', data),
    getAll: () => get('/connections'),
    create: (data: object) => post('/connections', data),
    update: (id: number, data: object) => put(`/connections/${id}`, data),
    delete: (id: number) => del(`/connections/${id}`),
    test: (id: number) => post(`/connections/${id}/test`),
    testOnes: (data: object) => post('/connections/test/ones', data),
    testJira: (data: object) => post('/connections/test/jira', data),
  },
};

