export class ApiError extends Error {
  /** @param {number} status @param {Record<string, any>} problem @param {number|null} [serverTime] */
  constructor(status, problem, serverTime = null) {
    super(String(problem.detail ?? problem.message ?? 'Falha na solicitação'));
    this.name = 'ApiError';
    this.status = status;
    this.code = String(problem.code ?? problem.error ?? 'REQUEST_FAILED');
    this.problem = problem;
    this.serverTime = serverTime;
  }
}

// SH-01: one place tells the shell that the API refused this browser. Without a
// session several routes answer 403, the same status as a missing permission,
// so the status alone proves nothing: the listener must ask the session route.
// That route (and login/logout, on the same path) never reports, or the check
// would trigger itself.
const SESSION_PATH = /^\/api\/v1\/sessions(?:\/|$)/u;
/** @type {Set<() => void>} */
const accessDeniedListeners = new Set();

/**
 * @param {() => void} listener
 * @returns {() => void} stops listening
 */
export function onAccessDenied(listener) {
  accessDeniedListeners.add(listener);
  return () => accessDeniedListeners.delete(listener);
}

/** @param {string} url @param {number} status */
function reportAccessDenied(url, status) {
  if (status !== 401 && status !== 403) return;
  if (SESSION_PATH.test(String(url).split(/[?#]/u)[0])) return;
  for (const listener of accessDeniedListeners) listener();
}

/**
 * SH-01: limits how often a refused request makes the shell confirm the
 * session. The first request checks at once; the ones that arrive during a
 * check share it; the ones that arrive soon after a check become a single
 * check at the end of the interval, so a page the person may not read never
 * turns into a burst and a session that dies meanwhile is still noticed.
 *
 * @param {{verify: () => Promise<boolean>, confirmedEveryMs?: number, retryEveryMs?: number}} options
 *   `verify` resolves true when the server gave a verdict; false when it could
 *   not (offline, 5xx, 429), which shortens the wait and never signs anyone out.
 */
export function createSessionCheck({
  verify,
  confirmedEveryMs = 30_000,
  retryEveryMs = 5_000,
}) {
  let generation = 0;
  let running = false;
  let nextAt = 0;
  /** @type {ReturnType<typeof globalThis.setTimeout>|undefined} */
  let timer;

  async function run() {
    const current = generation;
    running = true;
    let answered = false;
    try {
      answered = await verify();
    } catch {
      answered = false;
    }
    if (current !== generation) return;
    running = false;
    nextAt = Date.now() + (answered ? confirmedEveryMs : retryEveryMs);
  }

  return {
    request() {
      if (running || timer !== undefined) return;
      const wait = Math.min(nextAt - Date.now(), confirmedEveryMs);
      if (wait <= 0) {
        void run();
        return;
      }
      timer = globalThis.setTimeout(() => {
        timer = undefined;
        void run();
      }, wait);
    },
    /** A new login or a logout: nothing from the old session counts. */
    reset() {
      generation += 1;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      timer = undefined;
      running = false;
      nextAt = 0;
    },
  };
}

/** @param {string} name */
function readCookie(name) {
  const prefix = `${name}=`;
  return (
    document.cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
      ?.slice(prefix.length) ?? ''
  );
}

/**
 * @param {string} url
 * @param {{method?: string, body?: unknown, idempotencyKey?: string, headers?: Record<string,string>, signal?: AbortSignal, responseType?: 'pdf'}} [options]
 */
export async function request(url, options = {}) {
  options.signal?.throwIfAborted();
  const method = options.method ?? 'GET';
  const multipart = options.body instanceof globalThis.FormData;
  const headers = new globalThis.Headers({
    Accept:
      options.responseType === 'pdf' ? 'application/pdf' : 'application/json',
    ...options.headers,
  });
  if (multipart) headers.delete('Content-Type');
  else if (options.body !== undefined)
    headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie('crm_csrf');
    if (csrf) headers.set('X-CSRF-Token', decodeURIComponent(csrf));
  }
  if (options.idempotencyKey)
    headers.set('Idempotency-Key', options.idempotencyKey);
  const response = await globalThis.fetch(url, {
    method,
    headers,
    credentials: 'same-origin',
    body: multipart
      ? /** @type {FormData} */ (options.body)
      : options.body === undefined
        ? undefined
        : JSON.stringify(options.body),
    signal: options.signal,
  });
  reportAccessDenied(url, response.status);
  // The server's HTTP clock lets snapshot consumers check freshness even when
  // the device clock is inaccurate. Reject missing or noncanonical dates.
  const date = response.headers.get('date');
  const parsedDate = date === null ? NaN : Date.parse(date);
  const serverTime =
    Number.isFinite(parsedDate) && new Date(parsedDate).toUTCString() === date
      ? parsedDate
      : null;
  if (response.status === 304) {
    return {
      data: null,
      etag: response.headers.get('etag'),
      notModified: true,
    };
  }
  if (response.status === 204)
    return { data: null, etag: response.headers.get('etag') };
  const type = response.headers.get('content-type') ?? '';
  if (options.responseType === 'pdf' && response.ok) {
    if (!type.includes('application/pdf'))
      throw new Error('PDF_INVALID_RESPONSE');
    const data = await response.blob();
    options.signal?.throwIfAborted();
    return {
      data,
      headers: response.headers,
      serverTime,
      status: response.status,
    };
  }
  const data = type.includes('json') ? await response.json() : {};
  // WAP-T02-07: invalidation can occur while a response body is being read.
  options.signal?.throwIfAborted();
  if (!response.ok) {
    const problem = data && typeof data === 'object' ? data : {};
    const nested = problem.error;
    throw new ApiError(
      response.status,
      nested && typeof nested === 'object'
        ? { ...problem, ...nested }
        : problem,
      serverTime,
    );
  }
  return {
    data,
    etag: response.headers.get('etag'),
    serverTime,
    status: response.status,
  };
}

export function commandKey() {
  return globalThis.crypto.randomUUID();
}

/**
 * ADR 023: a multipart upload with progress, which fetch cannot report. Same
 * session, CSRF and Idempotency-Key rules as `request`; a failure arrives as
 * the same ApiError, and a lost connection as status 0.
 *
 * @param {string} url
 * @param {FormData} form
 * @param {{idempotencyKey: string, onProgress?: (fraction: number) => void, signal?: AbortSignal}} options
 * @returns {Promise<{data: any}>}
 */
export function upload(url, form, options) {
  return new Promise((resolve, reject) => {
    const xhr = new globalThis.XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Accept', 'application/json');
    const csrf = readCookie('crm_csrf');
    if (csrf) xhr.setRequestHeader('X-CSRF-Token', decodeURIComponent(csrf));
    xhr.setRequestHeader('Idempotency-Key', options.idempotencyKey);
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable)
        options.onProgress?.(event.loaded / event.total);
    });
    xhr.addEventListener('load', () => {
      /** @type {any} */
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ data });
        return;
      }
      reportAccessDenied(url, xhr.status);
      const nested = data?.error;
      reject(
        new ApiError(
          xhr.status,
          nested && typeof nested === 'object' ? { ...data, ...nested } : data,
        ),
      );
    });
    xhr.addEventListener('error', () =>
      reject(new ApiError(0, { code: 'NETWORK_ERROR' })),
    );
    xhr.addEventListener('abort', () =>
      reject(new ApiError(0, { code: 'UPLOAD_CANCELLED' })),
    );
    options.signal?.addEventListener('abort', () => xhr.abort(), {
      once: true,
    });
    xhr.send(form);
  });
}
