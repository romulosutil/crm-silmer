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
import {
  isNavigationFailure,
  NavigationFailureType,
  RouterLink,
  RouterView,
  useRoute,
  useRouter,
} from 'vue-router';
import AppIcon from './components/AppIcon.vue';
import AppToast from './components/AppToast.vue';
import AuthPanel from './components/AuthPanel.vue';
import BrandMark from './components/BrandMark.vue';
import RouteLoadState from './components/RouteLoadState.vue';
import ThemeSwitcher from './components/ThemeSwitcher.vue';
import { brand } from './brand/index.js';
import { ApiError, request } from './lib/api-client.js';
import { LiveEventStream } from './lib/event-stream.js';
import { canReadHealthErrors } from './lib/health-errors.js';
import {
  INBOX_UNREAD_STORAGE_KEY,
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
// Capture the initial promise before it can reject. A delayed page must not
// look like the login route while the session response is already available.
const initialNavigation = router.isReady().then(
  () => true,
  () => false,
);
const navigationPending = ref(true);
const pendingRoute = shallowRef(null);
const failedRoute = shallowRef(null);
const navigationState = ref(null);
let latestNavigation = null;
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
let sessionRefreshInFlight = false;
let sessionGeneration = 0;
let financeSessionTimer = 0;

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
/** @param {import('vue-router').RouteLocationNormalizedLoaded|import('vue-router').RouteLocationNormalized} target */
function canAccessRoute(target) {
  if (target.meta.requiresOlist) return canAccessOlist.value;
  if (isFinance.value) return target.path === '/conta';
  if (target.meta.requiresHealthErrors) return canAccessHealthErrors.value;
  return target.meta.requiresAdmin !== true || isAdmin.value;
}
const canAccessCurrentRoute = computed(() => canAccessRoute(route));

function guardRoute(target) {
  if (
    phase.value === 'authenticated' &&
    !target.meta.public &&
    target.path !== '/' &&
    !canAccessRoute(target)
  ) {
    announce('Você não tem acesso a essa área.');
    return homePath.value;
  }
}

const removeRouteHooks = [
  router.beforeEach((to) => {
    latestNavigation = to;
    pendingRoute.value = to;
    failedRoute.value = null;
    navigationPending.value = true;
    return guardRoute(to);
  }),
  // A session can change while a chunk downloads. Recheck before committing
  // the route; the template also checks access before mounting the view.
  router.beforeResolve(guardRoute),
  router.afterEach((to, _from, failure) => {
    if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
      // Choosing the current page cancels an earlier pending download even
      // though Vue Router skips beforeEach for this navigation.
      latestNavigation = to;
      pendingRoute.value = null;
      navigationPending.value = false;
      failedRoute.value = null;
      return;
    }
    if (latestNavigation !== to) return;
    pendingRoute.value = null;
    navigationPending.value = false;
    if (!failure) failedRoute.value = null;
  }),
  router.onError((_error, to) => {
    if (latestNavigation && latestNavigation !== to) return;
    latestNavigation = to;
    pendingRoute.value = null;
    navigationPending.value = false;
    failedRoute.value = to;
  }),
];
onBeforeUnmount(() => removeRouteHooks.forEach((remove) => remove()));

/** @param {import('vue-router').RouteLocationRaw} target */
async function changeRoute(target, { replace = true } = {}) {
  try {
    await (replace ? router.replace(target) : router.push(target));
  } catch {
    // onError owns the accessible recovery state. A page download failure
    // does not invalidate a successful login or automatically reload OAuth.
  }
}

async function retryRoute() {
  const target = failedRoute.value;
  if (!target || navigationPending.value) return;
  navigationPending.value = true;
  await changeRoute(target.fullPath, { replace: false });
}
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
const connectionDetail = computed(() => {
  if (isFinance.value)
    return 'Recarregue a página para ver os dados mais recentes';
  if (route.path === '/dashboard/agente')
    return 'Os números são consultados periodicamente. Confira abaixo o horário da última consulta';
  if (connection.value === 'indisponível')
    return 'Você pode continuar usando o CRM enquanto as atualizações automáticas estão pausadas';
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
    clearUnreadState();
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
  onState(value) {
    connection.value = value;
    if (value === 'indisponível') void refreshShellSession();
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
  if (unreadFetchTimer) globalThis.clearTimeout(unreadFetchTimer);
  unreadFetchTimer = 0;
  unreadState.value = emptyUnreadState();
  try {
    globalThis.localStorage?.removeItem(INBOX_UNREAD_STORAGE_KEY);
  } catch {
    // Nothing else to clear.
  }
}

async function observeInboxFromShell() {
  if (
    phase.value !== 'authenticated' ||
    isFinance.value ||
    globalThis.document?.visibilityState === 'hidden'
  )
    return;
  const sequence = ++unreadFetchSeq;
  try {
    const response = await request(
      // One default page is enough to notice an arrival: Responder is
      // ordered by the most recent message.
      inboxListUrl(
        {
          bucket: 'respond',
          consult: 'open',
          ownerScope: 'all',
          orderReadyOnly: false,
          ownerFilter: '',
        },
        50,
      ),
    );
    if (sequence !== unreadFetchSeq || phase.value !== 'authenticated') return;
    const openId = String(route.params.conversationId ?? '') || null;
    const result = observeConversations(
      unreadState.value,
      response.data?.items,
      { openId },
    );
    commitUnreadState(result.state);
    announceArrival(result.arrived);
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
  if (globalThis.document.visibilityState === 'visible')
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
watch([failedRoute, phase], async ([target]) => {
  if (!target || (!publicPage.value && phase.value !== 'authenticated')) return;
  await nextTick();
  if (failedRoute.value === target && !navigationPending.value)
    navigationState.value?.focusError();
});
if (!publicPage.value) void restoreSession();
onBeforeUnmount(() => {
  globalThis.document?.removeEventListener(
    'visibilitychange',
    onVisibilityChange,
  );
  if (unreadFetchTimer) globalThis.clearTimeout(unreadFetchTimer);
  inboxReplyDrafts.value.clear();
  stream.close();
  if (storeCountTimer) globalThis.clearTimeout(storeCountTimer);
  if (financeSessionTimer) globalThis.clearInterval(financeSessionTimer);
});

async function restoreSession() {
  phase.value = 'restoring';
  clearError();
  try {
    const response = await request('/api/v1/sessions/current');
    if (await showSession(response.data, false)) announce('Sessão restaurada.');
  } catch (error) {
    if (
      error instanceof ApiError &&
      [400, 401, 403, 404].includes(error.status)
    ) {
      await showSignedOut(false, true);
      announce('Entre para continuar.');
      return;
    }
    phase.value = 'unavailable';
    announce('Não foi possível verificar sua sessão.');
  }
}

async function refreshShellSession() {
  if (phase.value !== 'authenticated' || sessionRefreshInFlight) return;
  sessionRefreshInFlight = true;
  const generation = sessionGeneration;
  try {
    const response = await request('/api/v1/sessions/current');
    if (generation !== sessionGeneration || phase.value !== 'authenticated')
      return;
    session.value = response.data;
    await redirectUnauthorizedAdminRoute();
  } catch (error) {
    if (generation !== sessionGeneration || phase.value !== 'authenticated')
      return;
    if (error instanceof ApiError && [401, 403].includes(error.status)) {
      await showSignedOut(false, true);
    } else {
      announce('Não foi possível atualizar seu acesso. Tentaremos novamente.');
    }
  } finally {
    sessionRefreshInFlight = false;
  }
}

/** @param {Record<string, any>} value @param {boolean} [announceLogin] */
async function showSession(value, announceLogin = true) {
  const generation = ++sessionGeneration;
  const current = () =>
    generation === sessionGeneration && phase.value === 'authenticated';
  session.value = value;
  phase.value = 'authenticated';
  await initialNavigation;
  if (!current()) return false;
  // LOJ-24: a link opened without a session comes back to its page.
  if (route.path === '/' && !failedRoute.value && !pendingRoute.value) {
    await changeRoute(
      isFinance.value &&
        !(
          canOperateOlist.value &&
          safeReturnPath(route.query[RETURN_QUERY]) === '/olist'
        )
        ? homePath.value
        : (safeReturnPath(route.query[RETURN_QUERY]) ?? homePath.value),
    );
  }
  if (!current()) return false;
  await redirectUnauthorizedAdminRoute();
  if (!current()) return false;
  if (liveTopic.value) stream.start(liveTopic.value);
  else stream.close();
  void refreshStoreCount();
  // Baseline: the first time a conversation is seen nothing gets marked.
  void observeInboxFromShell();
  if (announceLogin) announce('Sessão iniciada com segurança.');
  return true;
}

async function redirectUnauthorizedAdminRoute() {
  if (
    phase.value !== 'authenticated' ||
    !route.matched.length ||
    canAccessCurrentRoute.value
  ) {
    return;
  }
  await changeRoute(homePath.value);
  announce('Você não tem acesso a essa área.');
}

/**
 * @param {boolean} [focus]
 * @param {boolean} [keepReturn] LOJ-24: keep the page asked for, so the
 *   login goes back to it; an explicit logout does not.
 */
async function showSignedOut(focus = true, keepReturn = false) {
  sessionGeneration += 1;
  const requested =
    pendingRoute.value?.fullPath ??
    failedRoute.value?.fullPath ??
    (route.matched.length
      ? route.fullPath
      : `${globalThis.location.pathname}${globalThis.location.search}${globalThis.location.hash}`);
  session.value = null;
  phase.value = 'signed-out';
  storeNewCount.value = 0;
  clearUnreadState();
  stream.close();
  activeView.value?.dispose();
  activeView.value = null;
  if (
    route.path !== '/' ||
    pendingRoute.value ||
    failedRoute.value ||
    !route.matched.length
  ) {
    const back = keepReturn ? safeReturnPath(requested) : null;
    await changeRoute(
      back ? { path: '/', query: { [RETURN_QUERY]: back } } : '/',
    );
  }
  clearError();
  if (focus) {
    await nextTick();
    authPanel.value?.focusHeading();
  }
}

async function logout() {
  logoutBusy.value = true;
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

  <RouterView v-if="publicPage" v-slot="{ Component }">
    <main
      v-if="!Component"
      class="public-content"
      :aria-busy="navigationPending ? 'true' : undefined"
    >
      <RouteLoadState
        ref="navigationState"
        :failed="Boolean(failedRoute)"
        @retry="retryRoute"
      />
    </main>
    <template v-else>
      <RouteLoadState
        v-if="navigationPending || failedRoute"
        ref="navigationState"
        :failed="Boolean(failedRoute)"
        @retry="retryRoute"
      />
      <component :is="Component" />
    </template>
  </RouterView>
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
            {{ connectionLabel }}
            <span class="sr-only">{{ connectionDetail }}</span>
          </span>
          <span
            v-if="route.path.startsWith('/inbox')"
            id="inbox-view-tools"
          ></span>
          <ThemeSwitcher class="topbar-theme" />
        </div>
      </header>
      <main
        id="main-content"
        tabindex="-1"
        :aria-busy="navigationPending ? 'true' : undefined"
      >
        <RouteLoadState
          v-if="navigationPending || failedRoute"
          ref="navigationState"
          :failed="Boolean(failedRoute)"
          @retry="retryRoute"
        />
        <RouterView v-slot="{ Component }">
          <component
            v-if="canAccessCurrentRoute"
            :is="Component"
            :key="route.meta.viewKey ?? route.fullPath"
            :session="session"
            :announce="announce"
            :show-error="showError"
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
