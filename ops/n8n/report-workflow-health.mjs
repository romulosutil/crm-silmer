import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const mainWorkflowId = 'k7tI6T4RhQPyJkn9';
const personalWorkflows = new Map([
  ['Silmer seller WhatsApp inbound', 'personalInbound'],
  ['Silmer seller WhatsApp challenge v1', 'personalChallenge'],
  ['Silmer seller WhatsApp control v1', 'personalControl'],
]);
const workflowScopes = ['main', ...personalWorkflows.values()];

/** @param {{from: string, until: string}} window */
function reportWindow({ from, until }) {
  const fromTime = Date.parse(from);
  const untilTime = Date.parse(until);
  if (
    !Number.isFinite(fromTime) ||
    !Number.isFinite(untilTime) ||
    fromTime > untilTime
  )
    throw new Error('Expected a valid report time window');
  return { fromTime, untilTime };
}

/** @param {string} id @param {string | null} name */
function workflowScope(id, name) {
  return id === mainWorkflowId ? 'main' : personalWorkflows.get(name ?? '');
}

/** @param {Record<string, any>} event */
function failureCategory(event) {
  if (event.mode === 'error') return 'ERROR_WORKFLOW_FAILED';
  if (
    event.lastNodeExecuted === 'CRM - Registrar status de entrega (MVP)' &&
    event.errorMessage === 'The resource you are requesting could not be found'
  )
    return 'CRM_RECEIPT_HTTP_NOT_FOUND';
  if (
    event.errorMessage ===
    'Your request is invalid or could not be processed by the service'
  ) {
    if (event.lastNodeExecuted === 'CRM - Registrar inbound (MVP)')
      return 'CRM_INBOUND_HTTP_REJECTED';
    if (event.lastNodeExecuted === 'CRM - Registrar handoff (MVP)')
      return 'CRM_HANDOFF_HTTP_REJECTED';
  }
  return 'WORKFLOW_FAILURE_UNCLASSIFIED';
}

/**
 * OPS-ERR-04/08: read n8n event bus records, exporting only aggregate metadata.
 * Rotated log boundaries describe available evidence, with no guarantee of
 * continuity between the first and last records.
 * @param {AsyncIterable<string> | Iterable<string>} lines
 * @param {{from: string, until: string}} window
 */
export async function summarizeWorkflowHealth(lines, { from, until }) {
  const { fromTime, untilTime } = reportWindow({ from, until });
  const workflows = Object.fromEntries(
    workflowScopes.map((name) => [
      name,
      {
        succeeded: 0,
        failed: 0,
        failureReasons: /** @type {Record<string, number>} */ ({}),
      },
    ]),
  );
  const seen = new Set();
  let first = Infinity;
  let last = -Infinity;
  let invalidLines = 0;
  let eventsWithoutId = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      invalidLines++;
      continue;
    }
    const time = Date.parse(entry?.ts ?? entry?.timestamp);
    if (!Number.isFinite(time)) continue;
    first = Math.min(first, time);
    last = Math.max(last, time);
    if (time < fromTime || time > untilTime) continue;
    const type = entry.eventName;
    if (type !== 'n8n.workflow.success' && type !== 'n8n.workflow.failed')
      continue;
    const event = entry.payload;
    if (!event || event.isManual !== false || event.mode === 'manual') continue;
    const scope = workflowScope(event.workflowId, event.workflowName);
    if (!scope) continue;
    const id = String(event.executionId ?? '');
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(id)) {
      eventsWithoutId++;
      continue;
    }
    const key = `${scope}:${type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const summary = workflows[scope];
    if (type === 'n8n.workflow.success') {
      summary.succeeded++;
    } else {
      summary.failed++;
      const reason = failureCategory(event);
      summary.failureReasons[reason] =
        (summary.failureReasons[reason] ?? 0) + 1;
    }
  }
  return {
    from: new Date(fromTime).toISOString(),
    until: new Date(untilTime).toISOString(),
    firstObserved: Number.isFinite(first)
      ? new Date(first).toISOString()
      : null,
    lastObserved: Number.isFinite(last) ? new Date(last).toISOString() : null,
    logBoundsCoverWindow: first <= fromTime && last >= untilTime,
    invalidLines,
    eventsWithoutId,
    workflows,
  };
}

/** @typedef {{workflowId: string, workflowName: string | null, status: 'new' | 'running' | 'waiting', count: number}} PendingCount */

/**
 * OPS-ERR-08: n8n soft-deletes runs excluded by the workflow retention settings.
 * During the interval before pruning, their stored status can still be running.
 * @param {(sql: string, params: Array<string | string[]>) => Promise<{rows: PendingCount[]}>} query
 * @param {{from: string, until: string}} window
 */
export async function summarizePendingExecutions(query, window) {
  const { fromTime, untilTime } = reportWindow(window);
  const from = new Date(fromTime).toISOString();
  const until = new Date(untilTime).toISOString();
  const { rows } = await query(
    `SELECT e."workflowId", w.name AS "workflowName", e.status, count(*)::int AS count
     FROM execution_entity e
     LEFT JOIN workflow_entity w ON w.id = e."workflowId"
     WHERE e."createdAt" BETWEEN $1 AND $2
       AND e."deletedAt" IS NULL
       AND e.status IN ('new', 'running', 'waiting')
       AND (e."workflowId" = $3 OR w.name = ANY($4::text[]))
     GROUP BY e."workflowId", w.name, e.status`,
    [from, until, mainWorkflowId, [...personalWorkflows.keys()]],
  );
  const workflows = Object.fromEntries(
    workflowScopes.map((scope) => [scope, { new: 0, running: 0, waiting: 0 }]),
  );
  let pending = 0;
  for (const row of rows) {
    const scope = workflowScope(row.workflowId, row.workflowName);
    if (!scope) continue;
    workflows[scope][row.status] += row.count;
    pending += row.count;
  }
  return { from, until, pending, workflows };
}

/** @param {{from: string, until: string}} window */
async function reportPendingFromN8nDatabase(window) {
  reportWindow(window);
  const env = process.env;
  if (env.DB_TYPE !== 'postgresdb')
    throw new Error('Pending report requires the n8n PostgreSQL environment');
  const { Client } = createRequire(
    '/usr/local/lib/node_modules/n8n/package.json',
  )('pg');
  const client = new Client({
    host: env.DB_POSTGRESDB_HOST,
    port: env.DB_POSTGRESDB_PORT,
    user: env.DB_POSTGRESDB_USER,
    password: env.DB_POSTGRESDB_PASSWORD,
    database: env.DB_POSTGRESDB_DATABASE,
    connectionTimeoutMillis: 4000,
  });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL statement_timeout = 4000');
    await client.query(
      "SELECT set_config('search_path', quote_ident($1), true)",
      [env.DB_POSTGRESDB_SCHEMA ?? 'public'],
    );
    const report = await summarizePendingExecutions(
      client.query.bind(client),
      window,
    );
    await client.query('ROLLBACK');
    return report;
  } finally {
    await client.end();
  }
}

/** @param {string[]} paths */
async function* readLogs(paths) {
  for (const path of paths) {
    yield* createInterface({
      input: createReadStream(path),
      crlfDelay: Infinity,
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const pending = args[0] === '--pending';
  const [from, until, ...paths] = pending ? args.slice(1) : args;
  if (!from || !until || (pending ? paths.length !== 0 : paths.length === 0))
    throw new Error(
      'Usage: node report-workflow-health.mjs <from-ISO> <until-ISO> <event-log> ...\n' +
        '       node report-workflow-health.mjs --pending <from-ISO> <until-ISO>',
    );
  const window = { from, until };
  const report = pending
    ? await reportPendingFromN8nDatabase(window)
    : await summarizeWorkflowHealth(readLogs(paths), window);
  process.stdout.write(`${JSON.stringify(report)}\n`);
}
