/**
 * Only a pinned asset from this build may be imported on an explicit retry.
 * Never execute a URL from a route parameter, external origin or API path.
 * @param {string} candidate @param {string} view
 * @param {'js'|'css'} type @param {string} origin
 */
export function routeAssetUrl(candidate, view, type, origin) {
  if (!/^[A-Za-z]+View$/u.test(view)) return null;
  try {
    const url = new URL(candidate, origin);
    const path =
      type === 'js'
        ? new RegExp(`^/assets/${view}-[A-Za-z0-9_-]+\\.js$`, 'u')
        : /^\/assets\/[A-Za-z0-9_-]+\.css$/u;
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      !path.test(url.pathname)
    )
      return null;
    return new URL(url.pathname, origin).href;
  } catch {
    return null;
  }
}

/** @param {string} view @param {unknown} error @param {'js'|'css'} type @param {number} startedAt */
function failedAsset(view, error, type, startedAt) {
  const origin = globalThis.location?.origin;
  if (!origin) return null;
  const message = error instanceof Error ? error.message : '';
  const candidates =
    message.match(/https?:\/\/[^\s"'<>`]+|\/assets\/[^\s"'<>`]+/gu) ?? [];
  for (const candidate of candidates) {
    const url = routeAssetUrl(candidate, view, type, origin);
    if (url) return url;
  }
  if (type === 'js') {
    // Some browsers omit the URL from the error. Same-origin resource timing
    // can still identify this view's pinned script, without parsing user data.
    const matches = new Set(
      (globalThis.performance?.getEntriesByType('resource') ?? [])
        .filter(
          (entry) =>
            entry.startTime >= startedAt &&
            'initiatorType' in entry &&
            entry.initiatorType === 'script',
        )
        .map((entry) => routeAssetUrl(entry.name, view, type, origin))
        .filter(Boolean),
    );
    // A cached or historical resource is not evidence of the failing import.
    // Ambiguous timings cannot authorize choosing a different build's script.
    return matches.size === 1 ? ([...matches][0] ?? null) : null;
  }
  return null;
}

/** Vite can preload several styles in parallel but reject with only one error.
 * Collect actual stylesheet errors, not timings that might be cache hits.
 * @param {string} view @param {Set<string>} failedStyles
 */
function observeStyleErrors(view, failedStyles) {
  /** @param {Event} event */
  const onError = (event) => {
    const link = event.target;
    if (
      !(link instanceof globalThis.HTMLLinkElement) ||
      link.rel !== 'stylesheet'
    )
      return;
    const url = routeAssetUrl(
      link.href,
      view,
      'css',
      globalThis.location.origin,
    );
    if (url) failedStyles.add(url);
  };
  globalThis.document?.addEventListener('error', onError, true);
  return () => globalThis.document?.removeEventListener('error', onError, true);
}

/** @param {string} asset @param {number} attempt */
function retryUrl(asset, attempt) {
  const url = new URL(asset);
  url.searchParams.set('crm-route-retry', String(attempt));
  return url.href;
}

/** @param {string} asset @param {number} attempt */
function reloadStyle(asset, attempt) {
  return new Promise((resolve, reject) => {
    const link = globalThis.document.createElement('link');
    link.rel = 'stylesheet';
    link.href = retryUrl(asset, attempt);
    link.onload = () => resolve(undefined);
    link.onerror = () => {
      link.remove();
      reject(new Error('Page styles unavailable'));
    };
    globalThis.document.head.append(link);
  });
}

/**
 * Preserve Vite's normal import/preload path. A browser caches failed module
 * fetches, so a subsequent user navigation needs a distinct module URL. The
 * retry pins the same hash and keeps OAuth/helper modules in this document.
 * @template T @param {string} view @param {() => Promise<T>} importer
 * @returns {() => Promise<T>}
 */
export function loadRoute(view, importer) {
  /** @type {Promise<T>|null} */
  let pending = null;
  /** @type {string|null} */
  let failedScript = null;
  const failedStyles = new Set();
  let attempt = 0;
  return () => {
    if (pending) return pending;
    const startedAt = globalThis.performance?.now() ?? 0;
    const stopStyleObserver = observeStyleErrors(view, failedStyles);
    pending = (async () => {
      attempt += 1;
      for (const style of failedStyles) {
        await reloadStyle(style, attempt);
        failedStyles.delete(style);
      }
      return failedScript
        ? import(/* @vite-ignore */ retryUrl(failedScript, attempt))
        : importer();
    })()
      .catch((error) => {
        const style = failedAsset(view, error, 'css', startedAt);
        if (style) failedStyles.add(style);
        if (!failedStyles.size)
          failedScript =
            failedAsset(view, error, 'js', startedAt) ?? failedScript;
        pending = null;
        throw error;
      })
      .finally(stopStyleObserver);
    return pending;
  };
}
