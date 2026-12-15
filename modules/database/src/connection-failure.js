/**
 * @typedef {(event: Readonly<{errorCode: 'DATABASE_CONNECTION_LOST'}>) => unknown} ConnectionLossObserver
 * @typedef {{release: (error?: Error) => void, on?: (event: 'error', listener: (error: Error) => void) => unknown, off?: (event: 'error', listener: (error: Error) => void) => unknown}} ReleasableConnection
 */

/** No driver error, SQL, client or credentials cross this observation boundary.
 * @param {ConnectionLossObserver} [onError]
 */
export function connectionLossNotifier(onError) {
  return () => {
    try {
      void Promise.resolve(
        onError?.(Object.freeze({ errorCode: 'DATABASE_CONNECTION_LOST' })),
      ).catch(() => {});
    } catch {
      // An observer cannot terminate the process or replace the work's error.
    }
  };
}

/**
 * Keep a checked-out client observed until its owner has finished cleanup.
 * Do not race the work or remove another owner's advisory-lease listeners.
 * @param {ReleasableConnection} client
 * @param {() => void} notify
 */
export function observeConnectionFailure(client, notify) {
  /** @type {Error|undefined} */
  let failure;
  /** @param {unknown} error */
  const lost = (error) => {
    if (failure) return;
    failure =
      error instanceof Error ? error : new Error('Database connection lost');
    notify();
  };
  client.on?.('error', lost);
  return {
    failure: () => failure,
    /** @param {Error} [workFailure] */
    release(workFailure) {
      try {
        // pg-pool synchronously installs its idle listener during release.
        client.release(failure ?? workFailure);
      } finally {
        client.off?.('error', lost);
      }
    },
  };
}
