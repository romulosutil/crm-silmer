export const SERVICES = Object.freeze({
  api: 'crm-silmer-api',
  worker: 'crm-silmer-worker',
});

export {
  commercialQuestions,
  MAX_COMMERCIAL_QUESTIONS,
} from './commercial-questions.js';

export {
  createSafeLogger,
  createSafeLogRecord,
  MetricRegistry,
  normalizeTraceId,
  REDACTED_FIELD_NAMES,
} from './observability.js';
