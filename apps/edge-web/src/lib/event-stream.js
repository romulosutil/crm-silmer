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
const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;

export class LiveEventStream {
  /** @param {{onChange:(event:Record<string,any>)=>void,onReset:()=>void,onSessionExpired?:()=>void,onState:(state:string)=>void}} handlers */
  constructor(handlers) {
    this.handlers = handlers;
    // stream_cursor is a single global sequence, so one cursor stays valid
    // across topics; events the current topic does not select are simply not
    // delivered.
    this.cursor = '';
    this.source = null;
    this.topic = 'inbox';
    this.retryDelay = FIRST_RETRY_MS;
    /** @type {ReturnType<typeof globalThis.setTimeout>|null} */
    this.retryTimer = null;
  }

  /** @param {string} [topic] @param {string} [cursor] */
  start(topic = this.topic, cursor = this.cursor) {
    this.close();
    this.topic = TOPIC_EVENTS[topic] ? topic : 'inbox';
    this.cursor = cursor || this.cursor;
    this.handlers.onState('conectando');
    this.#connect();
  }

  #connect() {
    const topic = this.topic;
    const query = new globalThis.URLSearchParams({ topic });
    if (this.cursor) query.set('after', this.cursor);
    const Source = globalThis.EventSource;
    if (!Source) {
      this.handlers.onState('indisponível');
      return;
    }
    const source = new Source(`/api/v1/events?${query}`, {
      withCredentials: true,
    });
    this.source = source;
    /** @param {string} name @param {(event: MessageEvent) => void} handler */
    const listen = (name, handler) => {
      source.addEventListener(name, (event) => {
        if (source === this.source)
          handler(/** @type {MessageEvent} */ (event));
      });
    };
    listen('open', () => {
      this.retryDelay = FIRST_RETRY_MS;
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
      if (source.readyState !== Source.CLOSED) {
        this.handlers.onState('reconectando');
        return;
      }
      // HTTP refusals can close EventSource permanently. Only replace a
      // closed source, since the browser already retries a connecting one.
      if (this.retryTimer !== null) return;
      const delay = this.retryDelay + Math.floor(Math.random() * 1_000);
      this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
      this.retryTimer = globalThis.setTimeout(() => {
        this.retryTimer = null;
        this.#connect();
      }, delay);
      this.handlers.onState('indisponível');
    });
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
    if (this.retryTimer !== null) globalThis.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryDelay = FIRST_RETRY_MS;
    const source = this.source;
    this.source = null;
    source?.close();
  }
}
