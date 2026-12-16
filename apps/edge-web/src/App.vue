<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  provide,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import AppIcon from './components/AppIcon.vue';
import AppToast from './components/AppToast.vue';
import AuthPanel from './components/AuthPanel.vue';
import BrandMark from './components/BrandMark.vue';
import ThemeSwitcher from './components/ThemeSwitcher.vue';
import { brand } from './brand/index.js';
import {
  ApiError,
  createSessionCheck,
  onAccessDenied,
  request,
} from './lib/api-client.js';
import { LiveEventStream } from './lib/event-stream.js';
import { canReadHealthErrors } from './lib/health-errors.js';
import {
  INBOX_UNREAD_STORAGE_KEY,
  dropMissingUnread,
  emptyUnreadState,
  isConversationUnread,
  markConversationRead,
  observeConversations,
  parseUnreadState,
  serializeUnreadState,
  unreadCount,
  unreadNoticeText,
  unreadTitle,
} from './lib/inbox-unread.js';
import { inboxListUrl } from './lib/inbox-turn.js';
import { RETURN_QUERY, safeReturnPath } from './lib/return-path.js';

const router = useRouter();
const route = useRoute();
const SIDEBAR_STORAGE_KEY = 'crm.sidebar.compact';
const sidebarMedia = globalThis.matchMedia?.('(max-width: 1199px)');
const sidebarNarrow = ref(sidebarMedia?.matches ?? false);
const sidebarPreference = ref(readSidebarPreference());
const sidebarTipsDismissed = ref(false);
const sidebarCompact = computed(
  () => sidebarPreference.value ?? sidebarNarrow.value,
);

/** @returns {boolean | null} */
function readSidebarPreference() {
  try {
    const value = globalThis.localStorage?.getItem(SIDEBAR_STORAGE_KEY);
    return value === 'true' ? true : value === 'false' ? false : null;
  } catch {
    return null;
  }
}

function toggleSidebar() {
  sidebarPreference.value = !sidebarCompact.value;
  try {
    globalThis.localStorage?.setItem(
      SIDEBAR_STORAGE_KEY,
      String(sidebarPreference.value),
    );
  } catch {
    // The menu remains usable when browser storage is unavailable.
  }
}

/** @param {MediaQueryListEvent} event */
function updateSidebarWidth(event) {
  sidebarNarrow.value = event.matches;
}
sidebarMedia?.addEventListener('change', updateSidebarWidth);
onBeforeUnmount(() =>
  sidebarMedia?.removeEventListener('change', updateSidebarWidth),
);
const phase = ref('restoring');
const session = shallowRef(null);
const activeView = shallowRef(null);
const authPanel = ref(null);
const errorMessage = ref('');
const errorSummary = ref(null);
const runtimeStatus = ref('Verificando sua sessão…');
const connection = ref('conectando');
const lastUpdatedAt = ref(0);
const moreOpen = ref(false);
const logoutBusy = ref(false);
let lastAnnouncement = '';
let financeSessionTimer = 0;

// SH-01: the session can end while the tab is open. Only the session route
// says so; everything else (a 401/403 on any request, a refused event stream,
// the tab coming back) just asks for a confirmation through `sessionCheck`.
const SESSION_RECHECK_AFTER_HIDDEN_MS = 60_000;
const sessionExpired = ref(false);
/** Changes at every login and logout: older answers no longer count. */
let sessionEpoch = 0;
/** @type {Promise<boolean>|null} */
let sessionRefresh = null;
/** @type {{userId: unknown}|null} who was signed in when the session ended */
let expiredSession = null;
let hiddenSince =
  globalThis.document?.visibilityState === 'hidden' ? Date.now() : 0;
const sessionCheck = createSessionCheck({
  verify: () => refreshShellSession(true),
});
function checkSession() {
  if (phase.value !== 'authenticated' || logoutBusy.value || publicPage.value)
    return;
  sessionCheck.request();
}
const stopAccessDenied = onAccessDenied(checkSession);

const user = computed(() => session.value?.user ?? session.value ?? {});
const sidebarUserName = computed(() => user.value.name || 'Conta autenticada');
const sidebarUserEmail = computed(() => user.value.email || '');
const sidebarUserInitials = computed(() =>
  sidebarUserName.value
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toLocaleUpperCase('pt-BR'),
);
const sessionSummary = computed(
  () =>
    (isAdmin.value ? 'Administrador' : null) ??
    session.value?.functionName ??
    user.value.functionName ??
    'Conta autenticada',
);
const pageTitle = computed(() => String(route.meta.title ?? 'CRM'));
const isAdmin = computed(() =>
  (user.value.capabilities ?? []).includes('COMMERCIAL_ADMIN'),
);
const isFinance = computed(() => user.value.functionName === 'Financeiro');
const canOperateOlist = computed(() => user.value.olistEnabled === true);
const canAccessOlist = computed(() => isAdmin.value || canOperateOlist.value);
const canAccessHealthErrors = computed(() => canReadHealthErrors(user.value));
// FINQ-20: the restricted profile has no page of its own; home is the only
// place it can work in, and the brand link names that destination.
const home = computed(() => {
  if (!isFinance.value) return { path: '/dashboard', label: 'Dashboard' };
  return canOperateOlist.value
    ? { path: '/olist', label: 'Olist' }
    : { path: '/conta', label: 'Minha conta' };
});
const homePath = computed(() => home.value.path);
const homeLabel = computed(() => home.value.label);
const canAccessCurrentRoute = computed(() => {
  if (route.meta.requiresOlist) return canAccessOlist.value;
  if (isFinance.value) return route.path === '/conta';
  if (route.meta.requiresHealthErrors) return canAccessHealthErrors.value;
  return route.meta.requiresAdmin !== true || isAdmin.value;
});
// One list feeds the sidebar, the rail and the mobile menu, so all of them
// always offer the same places (Usuários and Sair included on a phone). INBOX-RD-07:
// each item names its group; a group with no visible item leaves no gap.
const NAV_GROUPS = Object.freeze(['operacao', 'integracoes', 'admin', 'conta']);
const navItems = computed(() =>
  isFinance.value
    ? [
        ...(canOperateOlist.value
          ? [
              {
                to: '/olist',
                label: 'Olist',
                icon: 'package',
                group: 'integracoes',
              },
            ]
          : []),
        {
          to: '/conta',
          label: 'Minha conta',
          icon: 'account',
          group: 'conta',
        },
      ]
    : [
        {
          to: '/dashboard',
          label: 'Dashboard',
          short: 'Início',
          icon: 'dashboard',
          group: 'operacao',
        },
        {
          to: '/inbox',
          label: 'Caixa de Entrada',
          short: 'Caixa',
          icon: 'inbox',
          group: 'operacao',
          count: inboxUnreadCount,
          countLabel: inboxUnreadLabel,
        },
        {
          to: '/pedidos',
          label: 'Pedidos',
          icon: 'orders',
          group: 'operacao',
          count: storeNewCount,
          countLabel: storeCountLabel,
        },
        {
          to: '/clientes',
          label: 'Clientes',
          icon: 'clients',
          group: 'operacao',
        },
        ...(canAccessOlist.value
          ? [
              {
                to: '/olist',
                label: 'Olist',
                icon: 'package',
                group: 'integracoes',
              },
            ]
          : []),
        ...(isAdmin.value
          ? [
              {
                to: '/melhor-envio',
                label: 'Melhor Envio',
                icon: 'truck',
                group: 'integracoes',
              },
              {
                to: '/usuarios',
                label: 'Usuários',
                icon: 'team',
                group: 'admin',
              },
            ]
          : []),
        ...(canAccessHealthErrors.value
          ? [
              {
                to: '/saude-erros',
                label: 'Saúde e erros',
                icon: 'panel',
                group: 'admin',
              },
            ]
          : []),
        { to: '/conta', label: 'Conta', icon: 'account', group: 'conta' },
      ],
);
/** @param {Array<{group: string}>} items @returns {Array<{id: string, items: any[]}>} */
function groupNavItems(items) {
  return NAV_GROUPS.map((id) => ({
    id,
    items: items.filter((item) => item.group === id),
  })).filter((group) => group.items.length > 0);
}
const navGroups = computed(() => groupNavItems(navItems.value));

// Mobile-first: sellers live on the phone. The four daily places sit in a
// bottom bar under the thumb; the rest opens from "Mais".
const MOBILE_TABS = new Set(['/dashboard', '/inbox', '/pedidos', '/clientes']);
const mobileTabs = computed(() =>
  isFinance.value
    ? navItems.value
    : navItems.value.filter((item) => MOBILE_TABS.has(item.to)),
);
const mobileMore = computed(() =>
  isFinance.value
    ? []
    : navItems.value.filter((item) => !MOBILE_TABS.has(item.to)),
);
const mobileMoreGroups = computed(() => groupNavItems(mobileMore.value));
const moreActive = computed(() =>
  mobileMore.value.some((item) => sectionCurrent(item.to)),
);
/** @param {{label: string, count?: import('vue').Ref<number>, countLabel?: import('vue').Ref<string>}} item */
function tabName(item) {
  // The visible word must start the accessible name (WCAG 2.5.3): "Caixa"
  // reads "Caixa de Entrada"; "Início" stands for the Dashboard on its own.
  const base =
    item.short && !item.label.startsWith(item.short) ? item.short : item.label;
  const count = item.count?.value ?? 0;
  return count > 0 ? `${base}, ${count}${item.countLabel?.value ?? ''}` : base;
}

// PGE-01: the order page belongs to Pedidos. RouterLink only marks a link it
// matches exactly, so `/pedidos/07-CRM` would leave the menu dark; each item
// claims its whole section instead.
/** @param {string} to */
function sectionCurrent(to) {
  return route.path === to || route.path.startsWith(`${to}/`)
    ? 'page'
    : undefined;
}
const connectionLabel = computed(() => {
  if (isFinance.value) return 'Atualização manual';
  if (route.path === '/dashboard/agente') {
    if (connection.value === 'conectado') return 'Conexão ativa';
    if (connection.value === 'indisponível')
      return 'Conexão de eventos indisponível';
    return 'Conectando eventos…';
  }
  if (connection.value === 'conectado') return 'Atualizado agora';
  if (connection.value === 'reconectando') return 'Reconectando…';
  if (connection.value === 'indisponível')
    return 'Atualização automática pausada';
  return 'Preparando atualização…';
});
// SH-02: on a phone the live state needs words too (design.md §15); these fit
// beside the logo at 320 px. The full label stays for screen readers.
const connectionShortLabel = computed(() => {
  if (isFinance.value) return 'Atualização manual';
  if (connection.value === 'conectado') return '';
  if (connection.value === 'reconectando') return 'Reconectando…';
  if (connection.value === 'indisponível') return 'Atualização pausada';
  return 'Conectando…';
});
const connectionDetail = computed(() => {
  if (isFinance.value)
    return 'Recarregue a página para ver os dados mais recentes';
  if (route.path === '/dashboard/agente')
    return 'Os números são consultados periodicamente. Confira abaixo o horário da última consulta';
  return connection.value === 'conectado'
    ? 'Atualização automática ativa'
    : 'Tentando manter os dados atualizados';
});

// One live connection per session: the topic follows the route, because the
// server caps concurrent SSE streams and a second connection per user would
// halve how many people can stay online.
const readingCommercialDashboard = computed(
  () => route.path === '/dashboard' && isAdmin.value,
);
const liveEvent = ref(null);
const liveTopic = computed(() => (isFinance.value ? null : 'inbox'));
const stream = new LiveEventStream({
  onChange(event) {
    if (
      event.type === 'identity.user.changed' &&
      event.userId === user.value.id
    ) {
      void refreshShellSession();
    }
    activeView.value?.refreshFromEvent(event);
    liveEvent.value = { ...event, receivedAt: Date.now() };
    lastUpdatedAt.value = Date.now();
    if (!readingCommercialDashboard.value)
      announce('Conteúdo atualizado automaticamente.');
  },
  onReset() {
    // SH-04: the server also sends a reset for activity this person may not
    // see, so the marks stay and the next reading checks them.
    unreadNeedsCheck = true;
    void refreshShellSession();
    activeView.value?.reset();
    liveEvent.value = { receivedAt: Date.now(), reset: true };
    if (!readingCommercialDashboard.value)
      announce('A conexão foi ressincronizada.');
  },
  onSessionExpired() {
    clearUnreadState();
    void refreshShellSession();
    activeView.value?.reset();
    liveEvent.value = { receivedAt: Date.now(), reset: true };
  },
  onFailure: checkSession,
  onState(value) {
    connection.value = value;
    if (value === 'conectado' && lastUpdatedAt.value === 0) {
      lastUpdatedAt.value = Date.now();
    }
  },
});

provide('liveEvent', liveEvent);
provide('liveConnection', connection);
provide('sessionUser', user);

// COB-REV-01 / PCX-13: temporary replies survive Inbox → Pedido → Inbox,
// only inside this authenticated shell. No message content enters storage.
/** @type {import('vue').Ref<Map<string, string>>} */
const inboxReplyDrafts = ref(new Map());
provide('inboxReplyDrafts', inboxReplyDrafts);
watch(
  () => (phase.value === 'authenticated' ? (user.value.id ?? null) : null),
  () => {
    inboxReplyDrafts.value.clear();
    // Old pending sends retain their old scope, never the next account's map.
    inboxReplyDrafts.value = new Map();
  },
  { flush: 'sync' },
);

// Pesquisa UX 2026-10-15, achado 6: a visible confirmation of what a person
// just did, with an optional "Desfazer"; screen readers hear it once.
const toast = ref(null);
/**
 * @param {string} message
 * @param {{actionLabel?: string, onAction?: () => unknown, informational?: boolean}} [options]
 */
function notify(message, options) {
  toast.value?.notify(message, options);
  announce(message);
}
provide('notify', notify);

// LOJ-32 (ADR 031): the "Pedidos" item counts the new site orders — paid,
// not a test, ficha never printed. The Dashboard already reads the summary
// and publishes the number here (`storeNewCount`); on every other page the
// shell reads it when the session opens and after order events (collapsed).
// A failed read keeps the last number.
const storeNewCount = ref(0);
let storeCountTimer = 0;
const storeCountLabel = computed(() =>
  storeNewCount.value === 1 ? ' pedido novo do site' : ' pedidos novos do site',
);
provide('storeNewCount', storeNewCount);

async function refreshStoreCount() {
  if (
    phase.value !== 'authenticated' ||
    isFinance.value ||
    route.path === '/dashboard'
  )
    return;
  try {
    const response = await request('/api/v1/orders/summary');
    const count = Number(response.data?.storeNewCount ?? 0);
    storeNewCount.value = Number.isSafeInteger(count) && count > 0 ? count : 0;
  } catch {
    // The Dashboard notice stays the primary signal; the menu waits.
  }
}

function scheduleStoreCount() {
  if (storeCountTimer) globalThis.clearTimeout(storeCountTimer);
  storeCountTimer = globalThis.setTimeout(() => {
    storeCountTimer = 0;
    void refreshStoreCount();
  }, 300);
}

watch(liveEvent, (event) => {
  if (event?.reset || event?.type === 'inbox.order.changed') {
    scheduleStoreCount();
  }
});

// INBOX-RD-02: "mensagem nova" in the Caixa. The shell owns the state (the
// same pattern as the reply drafts) so the count shows on every screen; only
// ids and message ids are stored, never names or message text. Without
// storage (private mode, quota, blocked) it works in memory only.
const BASE_TITLE = globalThis.document?.title || 'CRM Silmer';
const UNREAD_FETCH_DELAY_MS = 1000;
const NEW_MESSAGE_ANNOUNCEMENT = 'Mensagem nova na Caixa de Entrada.';

/** @returns {import('./lib/inbox-unread.js').UnreadState} */
function readUnreadState() {
  try {
    return parseUnreadState(
      globalThis.localStorage?.getItem(INBOX_UNREAD_STORAGE_KEY),
    );
  } catch {
    return emptyUnreadState();
  }
}

/** @param {import('./lib/inbox-unread.js').UnreadState} state */
function persistUnreadState(state) {
  try {
    globalThis.localStorage?.setItem(
      INBOX_UNREAD_STORAGE_KEY,
      serializeUnreadState(state),
    );
  } catch {
    // The marks keep working in memory when browser storage is unavailable.
  }
}

const unreadState = shallowRef(readUnreadState());
const inboxUnreadCount = computed(() => unreadCount(unreadState.value));
const inboxUnreadLabel = computed(() =>
  inboxUnreadCount.value === 1
    ? ' conversa com mensagem nova'
    : ' conversas com mensagem nova',
);
let unreadFetchTimer = 0;
let unreadFetchSeq = 0;
/** SH-04: a reset arrived and the marks were not compared with the server yet. */
let unreadNeedsCheck = false;
const UNREAD_CHECK_MAX_PAGES = 5;

/** @param {import('./lib/inbox-unread.js').UnreadState} next */
function commitUnreadState(next) {
  if (next === unreadState.value) return;
  unreadState.value = next;
  persistUnreadState(next);
}

/** @param {unknown[]} arrived */
function announceArrival(arrived) {
  if (
    readingCommercialDashboard.value ||
    !Array.isArray(arrived) ||
    arrived.length === 0
  )
    return;
  // `announce` ignores a repeat of the last message; every arrival must be heard.
  lastAnnouncement = '';
  announce(NEW_MESSAGE_ANNOUNCEMENT);
}

provide('inboxUnread', {
  count: inboxUnreadCount,
  /** @param {string} conversationId */
  isUnread: (conversationId) =>
    isConversationUnread(unreadState.value, conversationId),
  /**
   * @param {any[]} conversations
   * @param {{openId?: string|null}} [options]
   * @returns {string[]} the ids that just arrived
   */
  observe(conversations, options = {}) {
    const result = observeConversations(
      unreadState.value,
      conversations,
      options,
    );
    commitUnreadState(result.state);
    return result.arrived;
  },
  /** @param {any} conversation */
  markRead(conversation) {
    commitUnreadState(markConversationRead(unreadState.value, conversation));
  },
  announceArrival,
});

function clearUnreadState() {
  unreadFetchSeq += 1;
  unreadNeedsCheck = false;
  if (unreadFetchTimer) globalThis.clearTimeout(unreadFetchTimer);
  unreadFetchTimer = 0;
  unreadState.value = emptyUnreadState();
  try {
    globalThis.localStorage?.removeItem(INBOX_UNREAD_STORAGE_KEY);
  } catch {
    // Nothing else to clear.
  }
}

/** Responder, everyone this person may see: the scope the marks come from. */
const UNREAD_SCOPE = Object.freeze({
  bucket: 'respond',
  consult: 'open',
  ownerScope: 'all',
  orderReadyOnly: false,
  ownerFilter: '',
});

/**
 * SH-04: after a reset, drops only the marks of conversations that left
 * Responder or this person's reach. The first page cannot prove that, so the
 * reading goes on until every mark was found or the list ended; a list longer
 * than the limit leaves the remaining marks as they are.
 *
 * @param {number} sequence
 * @param {import('./lib/inbox-unread.js').UnreadState} before
 * @param {any} firstPage
 */
async function checkUnreadMarks(sequence, before, firstPage) {
  /** @type {Set<string>} */
  const visible = new Set();
  let page = firstPage;
  for (let pages = 1; ; pages += 1) {
    // An answer without a list proves nothing; the next reading checks again.
    if (!Array.isArray(page?.items)) return;
    for (const item of page.items) visible.add(String(item?.id));
    const pending = Object.keys(unreadState.value.unread).some(
      (id) => !visible.has(id),
    );
    if (!pending || !page.nextCursor) break;
    if (pages >= UNREAD_CHECK_MAX_PAGES) {
      unreadNeedsCheck = false;
      return;
    }
    const response = await request(
      inboxListUrl(UNREAD_SCOPE, 100, page.nextCursor),
    );
    if (sequence !== unreadFetchSeq || phase.value !== 'authenticated') return;
    page = response.data;
  }
  unreadNeedsCheck = false;
  commitUnreadState(dropMissingUnread(unreadState.value, before, visible));
}

async function observeInboxFromShell() {
  if (
    phase.value !== 'authenticated' ||
    isFinance.value ||
    globalThis.document?.visibilityState === 'hidden'
  )
    return;
  const sequence = ++unreadFetchSeq;
  const before = unreadState.value;
  try {
    // One default page is enough to notice an arrival: Responder is
    // ordered by the most recent message.
    const response = await request(inboxListUrl(UNREAD_SCOPE, 50));
    if (sequence !== unreadFetchSeq || phase.value !== 'authenticated') return;
    const openId = String(route.params.conversationId ?? '') || null;
    const result = observeConversations(
      unreadState.value,
      response.data?.items,
      { openId },
    );
    commitUnreadState(result.state);
    announceArrival(result.arrived);
    if (unreadNeedsCheck)
      await checkUnreadMarks(sequence, before, response.data);
  } catch {
    // A failed read keeps the last marks; the next event tries again.
  }
}

function scheduleUnreadObserve() {
  if (unreadFetchTimer) globalThis.clearTimeout(unreadFetchTimer);
  unreadFetchTimer = globalThis.setTimeout(() => {
    unreadFetchTimer = 0;
    void observeInboxFromShell();
  }, UNREAD_FETCH_DELAY_MS);
}

function onVisibilityChange() {
  if (globalThis.document.visibilityState !== 'visible') {
    hiddenSince ||= Date.now();
    return;
  }
  // SH-01: the session may have ended while nobody was looking.
  const away = hiddenSince ? Date.now() - hiddenSince : 0;
  hiddenSince = 0;
  if (away >= SESSION_RECHECK_AFTER_HIDDEN_MS) checkSession();
  scheduleUnreadObserve();
}
globalThis.document?.addEventListener('visibilitychange', onVisibilityChange);

watch(liveEvent, (event) => {
  if (event?.reset || event?.type === 'inbox.conversation.changed') {
    scheduleUnreadObserve();
  }
});

watch(
  [inboxUnreadCount, phase],
  ([count, current]) => {
    globalThis.document.title = unreadTitle(
      BASE_TITLE,
      current === 'authenticated' ? count : 0,
    );
  },
  { immediate: true },
);

watch(liveTopic, (topic) => {
  if (phase.value !== 'authenticated') return;
  if (topic) stream.start(topic);
  else stream.close();
});

watch(isFinance, (finance) => {
  if (financeSessionTimer) globalThis.clearInterval(financeSessionTimer);
  financeSessionTimer = finance
    ? globalThis.setInterval(() => {
        if (globalThis.document.visibilityState === 'visible')
          void refreshShellSession();
      }, 30_000)
    : 0;
});

watch(
  () => route.fullPath,
  () => {
    moreOpen.value = false;
    clearError();
    void redirectUnauthorizedAdminRoute();
  },
);

// RFC 074 (LPC-02): a public page (the customer's payment link) renders
// alone. Resolved from the address before the router is ready, so it never
// asks for a session, never redirects to the login and never shows the shell.
const publicPage = computed(
  () =>
    route.meta.public === true ||
    (route.matched.length === 0 &&
      router.resolve(globalThis.location?.pathname ?? '/').meta.public ===
        true),
);
if (!publicPage.value) void restoreSession();
onBeforeUnmount(() => {
  globalThis.document?.removeEventListener(
    'visibilitychange',
    onVisibilityChange,
  );
  if (unreadFetchTimer) globalThis.clearTimeout(unreadFetchTimer);
  inboxReplyDrafts.value.clear();
  stream.close();
  stopAccessDenied();
  sessionCheck.reset();
  if (storeCountTimer) globalThis.clearTimeout(storeCountTimer);
  if (financeSessionTimer) globalThis.clearInterval(financeSessionTimer);
});

async function restoreSession() {
  phase.value = 'restoring';
  clearError();
  try {
    const response = await request('/api/v1/sessions/current');
    await showSession(response.data, false);
    announce('Sessão restaurada.');
  } catch (error) {
    if (
      error instanceof ApiError &&
      [400, 401, 403, 404].includes(error.status)
    ) {
      await showSignedOut({ focus: false, keepReturn: true });
      announce('Entre para continuar.');
      return;
    }
    phase.value = 'unavailable';
    announce('Não foi possível verificar sua sessão.');
  }
}

/**
 * Reads the session again; the calls that arrive meanwhile share the answer.
 *
 * @param {boolean} [quiet] an automatic confirmation: a failure is not news
 * @returns {Promise<boolean>} true when the server said whether it is valid
 */
function refreshShellSession(quiet = false) {
  if (phase.value !== 'authenticated' || logoutBusy.value)
    return Promise.resolve(false);
  if (sessionRefresh) return sessionRefresh;
  const current = readShellSession(quiet).finally(() => {
    if (sessionRefresh === current) sessionRefresh = null;
  });
  sessionRefresh = current;
  return current;
}

/** @param {boolean} quiet */
async function readShellSession(quiet) {
  const epoch = sessionEpoch;
  try {
    const response = await request('/api/v1/sessions/current');
    if (epoch !== sessionEpoch) return false;
    const value = response.data;
    if (quiet && JSON.stringify(value) === JSON.stringify(session.value))
      return true;
    // Another tab signed in as someone else: the marks are not theirs.
    if ((value?.user ?? value)?.id !== user.value.id) clearUnreadState();
    session.value = value;
    await redirectUnauthorizedAdminRoute();
    return true;
  } catch (error) {
    if (epoch !== sessionEpoch) return false;
    if (error instanceof ApiError && [401, 403].includes(error.status)) {
      await showSignedOut({ expired: true, keepReturn: true });
      announce('Entre para continuar.');
      return true;
    }
    if (!quiet)
      announce('Não foi possível atualizar seu acesso. Tentaremos novamente.');
    return false;
  }
}

/** Nothing asked under the previous session may act on the next one. */
function startSessionEpoch() {
  sessionEpoch += 1;
  sessionRefresh = null;
  sessionCheck.reset();
}

/** @param {Record<string, any>} value @param {boolean} [announceLogin] */
async function showSession(value, announceLogin = true) {
  startSessionEpoch();
  sessionExpired.value = false;
  session.value = value;
  // SH-01: the page where a session ended belongs to that person; someone
  // else signing in on the same browser starts from their own home.
  const samePerson =
    expiredSession === null || expiredSession.userId === user.value.id;
  expiredSession = null;
  phase.value = 'authenticated';
  // LOJ-24: a link opened without a session comes back to its page.
  if (route.path === '/') {
    const back = samePerson ? safeReturnPath(route.query[RETURN_QUERY]) : null;
    await router.replace(
      isFinance.value && !(canOperateOlist.value && back === '/olist')
        ? homePath.value
        : (back ?? homePath.value),
    );
  }
  await redirectUnauthorizedAdminRoute();
  if (liveTopic.value) stream.start(liveTopic.value);
  else stream.close();
  void refreshStoreCount();
  // Baseline: the first time a conversation is seen nothing gets marked.
  void observeInboxFromShell();
  if (announceLogin) announce('Sessão iniciada com segurança.');
}

async function redirectUnauthorizedAdminRoute() {
  if (phase.value !== 'authenticated' || canAccessCurrentRoute.value) {
    return;
  }
  await router.replace(homePath.value);
  announce('Você não tem acesso a essa área.');
}

/**
 * @param {{focus?: boolean, keepReturn?: boolean, expired?: boolean}} [options]
 *   `keepReturn` (LOJ-24): keep the page asked for, so the login goes back to
 *   it; an explicit logout does not. `expired` (SH-01): the session ended on
 *   its own, so the login says why it is there and takes the focus.
 */
async function showSignedOut({
  focus = true,
  keepReturn = false,
  expired = false,
} = {}) {
  startSessionEpoch();
  const epoch = sessionEpoch;
  sessionExpired.value = expired;
  expiredSession = expired ? { userId: user.value.id } : null;
  session.value = null;
  phase.value = 'signed-out';
  storeNewCount.value = 0;
  clearUnreadState();
  stream.close();
  activeView.value?.dispose();
  activeView.value = null;
  await router.isReady();
  if (route.path !== '/') {
    const back = keepReturn ? safeReturnPath(route.fullPath) : null;
    await router.replace(
      back ? { path: '/', query: { [RETURN_QUERY]: back } } : '/',
    );
  }
  if (epoch !== sessionEpoch) return;
  clearError();
  if (focus) {
    await nextTick();
    if (expired) authPanel.value?.focusEmail();
    else authPanel.value?.focusHeading();
  }
}

async function logout() {
  logoutBusy.value = true;
  // The person chose to leave: a refusal from here on is not an expiry.
  startSessionEpoch();
  stream.close();
  let serverConfirmed = true;
  try {
    await request('/api/v1/sessions/current', { method: 'DELETE' });
  } catch {
    serverConfirmed = false;
  } finally {
    logoutBusy.value = false;
    await showSignedOut();
    announce(
      serverConfirmed
        ? 'Sessão encerrada.'
        : 'Acesso local encerrado. A confirmação do servidor falhou.',
    );
  }
}

/** @param {KeyboardEvent} event */
function dismissSidebarTip(event) {
  const visible = Array.from(
    document.querySelectorAll('.app-sidebar .sidebar-tooltip'),
  ).some((element) => element.getClientRects().length > 0);
  if (!visible) return;
  sidebarTipsDismissed.value = true;
  // Dismiss only the visible tip; do not also discard the reply's media.
  event.preventDefault();
  event.stopPropagation();
}

/** @param {KeyboardEvent} event */
function handleShellKey(event) {
  if (event.key !== 'Escape' || !moreOpen.value) return;
  moreOpen.value = false;
  document.querySelector('#more-toggle')?.focus();
}

/** @param {string} message */
function announce(message) {
  if (message === lastAnnouncement) return;
  lastAnnouncement = message;
  runtimeStatus.value = '';
  globalThis.setTimeout(() => {
    runtimeStatus.value = message;
  }, 20);
}

/** @param {string} message @param {boolean} [focus] */
async function showError(message, focus = true) {
  errorMessage.value = message;
  if (!message || !focus) return;
  await nextTick();
  errorSummary.value?.focus();
}

/**
 * A view that failed because the session ended must not cover the login with
 * its own error or take the focus from it.
 *
 * @param {string} message @param {boolean} [focus]
 */
function showViewError(message, focus = true) {
  if (phase.value !== 'authenticated') return Promise.resolve();
  return showError(message, focus);
}

function clearError() {
  errorMessage.value = '';
}

/** @param {string} cursor */
function onCursor(cursor) {
  if (cursor && !stream.cursor) stream.cursor = cursor;
}
</script>

<template>
  <a v-if="!publicPage" class="skip-link" href="#main-content"
    >Pular para o conteúdo</a
  >

  <RouterView v-if="publicPage" />
  <div v-else-if="phase !== 'authenticated'" class="public-shell">
    <header class="site-header">
      <a class="brand" href="/" :aria-label="`${brand.productName}, início`">
        <BrandMark class="brand-logo" />
        <span class="product-label">CRM</span>
      </a>
      <p class="environment">
        <span class="environment-dot" aria-hidden="true"></span> Ambiente seguro
      </p>
    </header>
    <main id="main-content" class="public-content" tabindex="-1">
      <div class="intro">
        <h1>{{ brand.productName }}</h1>
        <p>{{ brand.tagline }}</p>
      </div>
      <p v-if="phase === 'restoring'" class="loading-state" role="status">
        Verificando sua sessão…
      </p>
      <section
        v-else-if="phase === 'unavailable'"
        class="surface unavailable-state"
        aria-labelledby="unavailable-title"
      >
        <h2 id="unavailable-title">Não foi possível verificar sua sessão</h2>
        <p>
          Seus dados não foram enviados. Confira a conexão e tente novamente.
        </p>
        <button class="primary" type="button" @click="restoreSession">
          Tentar novamente
        </button>
      </section>
      <AuthPanel
        v-else
        ref="authPanel"
        :expired="sessionExpired"
        @authenticated="showSession"
        @error="showError"
      />
    </main>
  </div>

  <div
    v-else
    class="app-shell"
    :data-sidebar="sidebarCompact ? 'compact' : 'expanded'"
    @keydown.esc.capture="dismissSidebarTip"
    @keydown="handleShellKey"
  >
    <aside
      class="app-sidebar"
      :data-tips-dismissed="sidebarTipsDismissed"
      @focusin="sidebarTipsDismissed = false"
      @pointerover="sidebarTipsDismissed = false"
    >
      <RouterLink
        class="brand app-brand"
        :to="homePath"
        :aria-label="`${brand.productName}, ${homeLabel}`"
      >
        <BrandMark class="brand-logo" />
        <BrandMark class="brand-monogram" variant="monogram" />
        <span class="product-label brand-label">CRM</span>
      </RouterLink>
      <button
        class="quiet sidebar-toggle"
        type="button"
        :aria-label="sidebarCompact ? 'Expandir menu' : 'Recolher menu'"
        :aria-expanded="!sidebarCompact"
        aria-controls="main-navigation"
        :title="sidebarCompact ? 'Expandir menu' : 'Recolher menu'"
        @click="toggleSidebar"
      >
        <AppIcon name="menu" />
        <span
          class="sidebar-tooltip"
          :data-label="sidebarCompact ? 'Expandir menu' : 'Recolher menu'"
          aria-hidden="true"
        ></span>
      </button>
      <nav id="main-navigation" aria-label="Navegação principal">
        <ul v-for="group in navGroups" :key="group.id" class="nav-group">
          <li v-for="item in group.items" :key="item.to">
            <RouterLink v-slot="{ href, navigate }" :to="item.to" custom>
              <a
                :href="href"
                :aria-current="sectionCurrent(item.to)"
                :title="item.label"
                @click="navigate"
              >
                <AppIcon :name="item.icon" />
                <span class="nav-label">{{ item.label }}</span>
                <span
                  class="sidebar-tooltip"
                  :data-label="item.label"
                  aria-hidden="true"
                ></span>
                <span v-if="item.count?.value > 0" class="nav-count"
                  >{{ item.count.value
                  }}<span class="sr-only">{{
                    item.countLabel?.value
                  }}</span></span
                >
              </a>
            </RouterLink>
          </li>
        </ul>
      </nav>
      <div class="sidebar-footer">
        <div class="sidebar-account">
          <span class="sidebar-account-avatar" aria-hidden="true">{{
            sidebarUserInitials
          }}</span>
          <span class="sidebar-account-copy">
            <strong class="sidebar-account-name" :title="sidebarUserName">{{
              sidebarUserName
            }}</strong>
            <span v-if="sidebarUserEmail" :title="sidebarUserEmail">{{
              sidebarUserEmail
            }}</span>
          </span>
        </div>
        <button
          class="quiet sidebar-logout"
          type="button"
          :disabled="logoutBusy"
          :title="logoutBusy ? 'Saindo…' : 'Sair'"
          @click="logout"
        >
          <AppIcon name="logout" />
          <span class="nav-label">{{ logoutBusy ? 'Saindo…' : 'Sair' }}</span>
          <span
            class="sidebar-tooltip"
            data-label="Sair"
            aria-hidden="true"
          ></span>
        </button>
      </div>
    </aside>
    <div class="app-frame">
      <header class="app-topbar">
        <RouterLink
          class="topbar-brand"
          :to="homePath"
          :aria-label="`${brand.productName}, ${homeLabel}`"
        >
          <BrandMark class="topbar-logo" />
        </RouterLink>
        <p class="topbar-trail">
          <span class="topbar-company">{{ brand.companyName }}</span>
          <AppIcon class="topbar-separator" name="chevron" />
          <strong class="topbar-title">{{ pageTitle }}</strong>
        </p>
        <div class="topbar-tools">
          <span class="topbar-role">{{ sessionSummary }}</span>
          <span
            class="connection-state"
            :data-state="isFinance ? 'manual' : connection"
            :data-updated-at="lastUpdatedAt"
            :title="connectionDetail"
            :aria-label="`${connectionLabel}. ${connectionDetail}`"
          >
            <span class="connection-label">{{ connectionLabel }}</span>
            <span class="connection-label-short" aria-hidden="true">{{
              connectionShortLabel
            }}</span>
            <span class="sr-only">{{ connectionDetail }}</span>
          </span>
          <span
            v-if="route.path.startsWith('/inbox')"
            id="inbox-view-tools"
          ></span>
          <ThemeSwitcher class="topbar-theme" />
        </div>
      </header>
      <main id="main-content" tabindex="-1">
        <RouterView v-slot="{ Component }">
          <component
            v-if="canAccessCurrentRoute"
            :is="Component"
            :key="route.meta.viewKey ?? route.fullPath"
            :session="session"
            :announce="announce"
            :show-error="showViewError"
            :on-cursor="onCursor"
            @active-view="activeView = $event"
          />
        </RouterView>
      </main>
      <nav
        class="mobile-nav"
        :data-finance="isFinance || undefined"
        :data-olist="(isFinance && canOperateOlist) || undefined"
        aria-label="Navegação móvel"
      >
        <RouterLink
          v-for="item in mobileTabs"
          :key="item.to"
          v-slot="{ href, navigate }"
          :to="item.to"
          custom
        >
          <a
            class="mobile-tab"
            :href="href"
            :aria-current="sectionCurrent(item.to)"
            :aria-label="tabName(item)"
            @click="navigate"
          >
            <span class="mobile-tab-icon">
              <AppIcon :name="item.icon" />
              <span
                v-if="item.count?.value > 0"
                class="nav-count"
                aria-hidden="true"
                >{{ item.count.value }}</span
              >
            </span>
            <span class="mobile-tab-label">{{ item.short ?? item.label }}</span>
          </a>
        </RouterLink>
        <button
          v-if="mobileMore.length"
          id="more-toggle"
          class="mobile-tab"
          type="button"
          :aria-expanded="moreOpen"
          aria-controls="mobile-more"
          :data-active="moreActive || undefined"
          @click="moreOpen = !moreOpen"
        >
          <span class="mobile-tab-icon"><AppIcon name="more" /></span>
          <span class="mobile-tab-label">Mais</span>
        </button>
      </nav>
      <div
        v-if="moreOpen"
        class="mobile-more-backdrop"
        aria-hidden="true"
        @click="moreOpen = false"
      ></div>
      <section
        id="mobile-more"
        class="mobile-more"
        aria-label="Mais opções"
        :hidden="!moreOpen"
      >
        <template v-if="moreOpen">
          <div class="mobile-more-account">
            <span class="sidebar-account-avatar" aria-hidden="true">{{
              sidebarUserInitials
            }}</span>
            <span class="sidebar-account-copy">
              <strong class="sidebar-account-name">{{
                sidebarUserName
              }}</strong>
              <span>{{ sessionSummary }}</span>
            </span>
          </div>
          <ul
            v-for="group in mobileMoreGroups"
            :key="group.id"
            class="nav-group"
          >
            <li v-for="item in group.items" :key="item.to">
              <RouterLink v-slot="{ href, navigate }" :to="item.to" custom>
                <a
                  class="mobile-more-link"
                  :href="href"
                  :aria-current="sectionCurrent(item.to)"
                  @click="navigate"
                >
                  <AppIcon :name="item.icon" />{{ item.label }}
                </a>
              </RouterLink>
            </li>
          </ul>
          <div class="mobile-more-theme">
            <span>Aparência</span>
            <ThemeSwitcher />
          </div>
          <button
            class="quiet mobile-logout"
            type="button"
            :disabled="logoutBusy"
            @click="logout"
          >
            <AppIcon name="logout" />
            {{ logoutBusy ? 'Saindo…' : 'Sair' }}
          </button>
        </template>
      </section>
    </div>
  </div>

  <!-- RFC 074 (LPC-02): the customer's page has no session to announce. -->
  <p v-if="!publicPage" class="sr-only" role="status" aria-live="polite">
    {{ runtimeStatus }}
  </p>
  <AppToast ref="toast" />
  <div
    v-if="errorMessage"
    ref="errorSummary"
    class="error toast"
    role="alert"
    tabindex="-1"
  >
    {{ errorMessage }}
  </div>
</template>
