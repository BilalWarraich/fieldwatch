import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: 'fieldwatch_' });

/**
 * HTTP latency labelled by the matched route template (/api/observations/:id), never
 * the raw URL. Raw URLs contain ids and would create one time series per record.
 */
export const httpDuration = new Histogram({
  name: 'fieldwatch_http_request_duration_seconds',
  help: 'HTTP request latency by route template',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});

export const dbQueryDuration = new Histogram({
  name: 'fieldwatch_db_query_duration_seconds',
  help: 'Postgres query latency',
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 1],
  registers: [registry],
});

export const observationsCreated = new Counter({
  name: 'fieldwatch_observations_created_total',
  help: 'Observations reported, by severity',
  labelNames: ['severity'] as const,
  registers: [registry],
});

export const transitionsTotal = new Counter({
  name: 'fieldwatch_observation_transitions_total',
  help: 'Workflow transitions, by target status',
  labelNames: ['to'] as const,
  registers: [registry],
});

export const authEvents = new Counter({
  name: 'fieldwatch_auth_events_total',
  help: 'Authentication outcomes',
  labelNames: ['event'] as const,
  registers: [registry],
});

export const notificationsCreated = new Counter({
  name: 'fieldwatch_notifications_created_total',
  help: 'In-app notifications created, by kind',
  labelNames: ['kind'] as const,
  registers: [registry],
});

export const wsConnections = new Gauge({
  name: 'fieldwatch_ws_connections',
  help: 'Open realtime connections on this instance',
  registers: [registry],
});
