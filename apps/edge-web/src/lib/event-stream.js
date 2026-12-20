/**
 * Named events published per topic by `GET /api/v1/events`. A topic that is not
 * listed here would connect but never deliver anything, so keep this in sync
 * with the API event formatter.
 */
/** @type {Readonly<Record<string, readonly string[]>>} */
const TOPIC_EVENTS = Object.freeze({
  inbox: Object.freeze([
    'inbox.contact.changed',
    'inbox.conversation.changed',
    'inbox.order.changed',
    'identity.user.changed',
  ]),
});

export const LIVE_TOPICS = Object.freeze(Object.keys(TOPIC_EVENTS));

// SH-02: EventSource only reconnects by itself after a dropped connection. An
// answer other than 200 (502 in a deploy, 429 at capacity, 403 without a
// session) closes it for good, so this class opens the next one.
const SOURCE_CLOSED = 2;
const RETRY_FLOOR_MS = 2_000;
const RETRY_CEILING_MS = 60_000;

/**
 * The wait before the next attempt: 2–4 s after the first failure, doubling up
 * to 30–60 s. Half of it is random so a deploy does not bring everyone back in
 * the same second.
 *
 * @param {number} failures consecutive failures, from 1
 * @param {() => number} [random]
 */
export function reconnectDelay(failures, random = Math.random) {
  const ceiling = Math.min(
    RETRY_CEILING_MS,
    RETRY_FLOOR_MS * 2 ** Math.min(Math.max(failures, 1), 10),
  );
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

export class LiveEventStream {
  /** @param {{onChange:(event:Record<string,any>)=>void,onReset:()=>void,onSessionExpired?:()=>void,onFailure?:()=>void,onState:(state:string)=>void}} handlers
   *   `onFailure`: the server refused the stream; the session may be over. */
  constructor(handlers) {
    this.handlers = handlers;
    this.failures = 0;
    this.openedAt = 0;
    /** @type {ReturnType<typeof globalThis.setTimeout>|undefined} */
    this.retryTimer = undefined;
    this.listening = false;
    this.wake = () => this.retryNow();
    // stream_cursor is a single global sequence, so one cursor stays valid
    // across topics; events the current topic does not select are simply not
    // delivered.
    this.cursor = '';
    this.source = null;
    this.topic = 'inbox';
  }

  /** @param {string} [topic] @param {string} [cursor] */
  start(topic = this.topic, cursor = this.cursor) {
    const nextTopic = TOPIC_EVENTS[topic] ? topic : 'inbox';
    this.close();
    this.topic = nextTopic;
    this.cursor = cursor || this.cursor;
    if (!globalThis.EventSource) {
      this.handlers.onState('indisponível');
      return;
    }
    this.listening = true;
    globalThis.document?.addEventListener?.('visibilitychange', this.wake);
    globalThis.addEventListener?.('online', this.wake);
    this.handlers.onState('conectando');
    this.open();
  }

  /**
   * One connection at a time: the previous one always closes first. The server
   * compares `after` with its own cursor and sends what was missed, or a
   * reset, so the screens catch up by themselves.
   */
  open() {
    this.cancelRetry();
    this.source?.close();
    this.openedAt = Date.now();
    const topic = this.topic;
    const query = new globalThis.URLSearchParams({ topic });
    if (this.cursor) query.set('after', this.cursor);
    const source = new globalThis.EventSource(`/api/v1/events?${query}`, {
      withCredentials: true,
    });
    this.source = source;
    /** @param {string} name @param {(event: MessageEvent) => void} handle */
    const listen = (name, handle) =>
      source.addEventListener(name, (event) => {
        // A replaced connection has nothing more to say.
        if (this.source === source)
          handle(/** @type {MessageEvent} */ (/** @type {unknown} */ (event)));
      });
    listen('open', () => {
      this.failures = 0;
      this.handlers.onState('conectado');
    });
    for (const name of TOPIC_EVENTS[topic]) {
      listen(name, (event) => this.consume(event, false));
    }
    listen('stream.reset', (event) => this.consume(event, true));
    listen('session.expired', (event) => {
      if (event.lastEventId) this.cursor = event.lastEventId;
      this.handlers.onSessionExpired?.();
    });
    listen('message', (event) => {
      const parsed = this.parse(event.data);
      if (parsed.type === 'stream.reset') this.consume(event, true);
      else if (TOPIC_EVENTS[topic].includes(parsed.type)) {
        this.consume(event, false);
      }
    });
    listen('error', () => {
      this.handlers.onState('reconectando');
      // Still CONNECTING: the browser is already trying again by itself.
      if (source.readyState !== SOURCE_CLOSED) return;
      this.failures += 1;
      this.scheduleRetry(reconnectDelay(this.failures));
      this.handlers.onFailure?.();
    });
  }

  /** @param {number} delay */
  scheduleRetry(delay) {
    this.cancelRetry();
    this.retryTimer = globalThis.setTimeout(() => this.open(), delay);
  }

  cancelRetry() {
    if (this.retryTimer !== undefined) globalThis.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  /**
   * The tab is visible again or the network is back: do not wait for the long
   * timer. Attempts stay at least 2 s apart, however often the tab flips.
   */
  retryNow() {
    if (!this.listening || globalThis.document?.visibilityState === 'hidden')
      return;
    if (
      this.retryTimer === undefined &&
      this.source?.readyState !== SOURCE_CLOSED
    )
      return;
    this.failures = 0;
    const wait = Math.min(
      RETRY_FLOOR_MS,
      RETRY_FLOOR_MS - (Date.now() - this.openedAt),
    );
    if (wait > 0) this.scheduleRetry(wait);
    else this.open();
  }

  /** @param {MessageEvent} event @param {boolean} reset */
  consume(event, reset) {
    if (event.lastEventId) this.cursor = event.lastEventId;
    const payload = this.parse(event.data);
    if (payload.cursor) this.cursor = String(payload.cursor);
    reset
      ? this.handlers.onReset()
      : this.handlers.onChange({
          ...payload,
          type: event.type === 'message' ? payload.type : event.type,
        });
  }

  /** @param {string} value */
  parse(value) {
    try {
      return JSON.parse(value);
    } catch {
      return {};
    }
  }

  close() {
    this.cancelRetry();
    if (this.listening) {
      globalThis.document?.removeEventListener?.('visibilitychange', this.wake);
      globalThis.removeEventListener?.('online', this.wake);
    }
    this.listening = false;
    this.failures = 0;
    const source = this.source;
    this.source = null;
    source?.close();
  }
}
