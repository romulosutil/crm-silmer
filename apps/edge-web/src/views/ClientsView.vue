<script setup>
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch,
} from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '../components/AppIcon.vue';
import ClientRegistration from '../components/ClientRegistration.vue';
import ClientOrders from '../components/ClientOrders.vue';
import ClientFirstMessage from '../components/ClientFirstMessage.vue';
import NewClient from '../components/NewClient.vue';
import PortfolioCreate from '../components/PortfolioCreate.vue';
import { commandKey, request } from '../lib/api-client.js';
import {
  CHANNEL_LABELS,
  conversationLabel,
  dateTimeBR,
  formatPhoneNumber,
} from '../lib/format.js';

const LIVE_REFRESH_DELAY_MS = 250;
/** Resets of one server batch arrive together: one reading answers them all. */
const ACCESS_COALESCE_MS = 16;
/** How long what is on screen may wait for its confirmation. */
const ACCESS_GRACE_MS = 400;
const ACCESS_TIMEOUT_MS = 10_000;

const props = defineProps({
  selectedId: { type: String, default: '' },
  mine: { type: Boolean, default: false },
});
const liveEvent = inject('liveEvent', ref(null));
const sessionUser = inject('sessionUser', ref({}));
const notify = inject('notify', () => {});
const router = useRouter();
const heading = ref(null);
const searchInput = ref(null);
const query = ref('');
const creationOrigin = ref('');
const creationOriginEnabled = ref(false);
const loading = ref(true);
const detailLoading = ref(false);
const refreshing = ref(false);
const hasLoadedContacts = ref(false);
const error = ref('');
const contacts = ref([]);
const totalCount = ref(0);
const nextCursor = ref(null);
const loadingMore = ref(false);
const detail = ref(null);
const busy = ref(false);
const renaming = ref(false);
const draftName = ref('');
const renameBase = ref(null);
const renameConflict = ref(false);
const renameCurrentKnown = ref(false);
const actionMessage = ref('');
const nameInput = ref(null);
const renameTrigger = ref(null);
// WAP-01: "Atenda com seu WhatsApp" only for a seller who may pair and has
// no connected line. "Agora não" is remembered per user in this browser only
// (a viewer convenience; nothing depends on it).
const ONBOARDING_DISMISSED_KEY = 'crm.portfolio-whatsapp-onboarding.dismissed';
const personalWhatsApp = ref(null);
const onboardingDismissed = ref(false);
// The authenticated portfolio endpoint decides access, including for admins.
const portfolioUnavailable = ref(false);
const showOnboarding = computed(
  () =>
    props.mine &&
    !portfolioUnavailable.value &&
    !onboardingDismissed.value &&
    personalWhatsApp.value?.available === true &&
    personalWhatsApp.value?.line?.state !== 'connected',
);
const linking = ref(false);
let linkAttempt;
let listController;
let detailController;
let appendController;
let commandController;
let refreshTimer = 0;
let searchTimer = 0;
let disposed = false;

// SH-03 / WAP-T02-07: the server answers with a bare `stream.reset` for every
// event this person may not see, so a colleague's message and a revoked access
// look alike here. A reset has the list and the ficha read again at once. They
// stay as they are for a short grace, counted from the first reset not yet
// confirmed; past it, or when the reading fails, they leave the screen, the tab
// order and the accessibility tree until a reading asked for after the last
// reset succeeds. The components stay mounted, so a draft lives in memory only.
/** @typedef {'confirmed'|'checking'|'hidden'|'failed'} Access */
const listAccess = ref(/** @type {Access} */ ('confirmed'));
const detailAccess = ref(/** @type {Access} */ ('confirmed'));
const accessRetrying = ref(false);
/** The client open was refused: say so and do not open another by itself. */
const denied = ref(false);
/** The last list answer used a search or a filter (empty list, design §16). */
const listFiltered = ref(false);
let accessEpoch = 0;
let listEpoch = 0;
let detailEpoch = 0;
let detailTarget = '';
/** When the open doubt about each part started, and the end of its grace. */
const doubt = {
  list: { access: listAccess, since: 0, timer: 0 },
  detail: { access: detailAccess, since: 0, timer: 0 },
};
/** "Carregar mais" asked while the list was being checked. */
let moreWanted = false;
let pageScroll = 0;
/** @type {null|{element: any, part: 'list'|'detail', start: number|null, end: number|null}} */
let heldFocus = null;
const privateArea = ref(null);
const listTitle = ref(null);
const listRegion = ref(null);
const detailPanel = ref(null);
const detailTitle = ref(null);
const firstMessage = ref(null);
const clientOrders = ref(null);
let listPosition = { page: 0, top: 0, left: 0 };

// "Meus pedidos deste cliente" hears the live events through this ref, without
// the resets: those are answered together with the reading of the client.
const ordersEvent = ref(null);
provide('liveEvent', ordersEvent);
// WAP-22: first-message drafts and their pending attempt, per contact, only in
// this view's memory. A new epoch remounts the composer: reads and the
// command are aborted and a late answer can neither show nor navigate.
/** @type {Map<string, {text?: string, attempt?: unknown, uncertain?: boolean}>} */
const firstMessageDrafts = new Map();
const firstMessageEpoch = ref(0);

const filtered = computed(() => contacts.value);
const selected = computed(() => detail.value?.contact ?? null);
const listHidden = computed(() =>
  ['hidden', 'failed'].includes(listAccess.value),
);
const detailHidden = computed(() =>
  ['hidden', 'failed'].includes(detailAccess.value),
);
const alertText = computed(
  () =>
    error.value ||
    (denied.value ? 'Este cliente não está disponível para seu acesso.' : ''),
);

async function onClientCreated(id) {
  await router.push(`/meus-clientes/${encodeURIComponent(id)}`);
  await loadContacts(true);
}

async function linkSelected() {
  const contact = selected.value;
  if (!contact || linking.value) return;
  const fingerprint = `${contact.id}:${contact.version}`;
  if (linkAttempt?.fingerprint !== fingerprint)
    linkAttempt = { fingerprint, key: commandKey() };
  const controller = new AbortController();
  commandController?.abort();
  commandController = controller;
  linking.value = true;
  error.value = '';
  try {
    await request(`/api/v1/me/clients/${encodeURIComponent(contact.id)}/link`, {
      method: 'POST',
      body: { expectedVersion: contact.version },
      idempotencyKey: linkAttempt.key,
      signal: controller.signal,
    });
    if (commandController !== controller || selected.value?.id !== contact.id)
      return;
    linkAttempt = undefined;
    await router.push(`/meus-clientes/${encodeURIComponent(contact.id)}`);
  } catch (cause) {
    if (commandController !== controller || cause?.name === 'AbortError')
      return;
    error.value =
      cause?.status === 409
        ? 'O cadastro ou vínculo mudou. Atualize o cliente antes de tentar novamente.'
        : 'Não foi possível vincular este cliente à sua carteira.';
  } finally {
    if (commandController === controller) linking.value = false;
  }
}

/** @param {unknown} origin */
function creationOriginLabel(origin) {
  return origin === 'manual'
    ? 'Manual'
    : origin === 'inbound'
      ? 'Contato recebido'
      : 'Origem indisponível';
}

/** @param {string} needle @param {string} origin @param {AbortSignal} signal @param {string|null} [cursor] */
function requestContacts(needle, origin, signal, cursor = null) {
  const filters = {
    limit: 100,
    ...(origin ? { creationOrigin: origin } : {}),
    ...(cursor ? { cursor } : {}),
  };
  if (!props.mine && needle)
    return request('/api/v1/contacts/search', {
      body: { ...filters, q: needle },
      method: 'POST',
      signal,
    });
  const params = new URLSearchParams(
    Object.entries({ ...filters, ...(needle ? { q: needle } : {}) }).map(
      ([key, value]) => [key, String(value)],
    ),
  );
  return request(
    `${props.mine ? '/api/v1/me/clients' : '/api/v1/contacts'}?${params}`,
    { signal },
  );
}

/** @param {any} cause */
function resetUnavailableOrigin(cause) {
  if (
    Number(cause?.status) !== 409 ||
    cause?.code !== 'CONTACT_ORIGIN_NOT_RELEASED'
  )
    return false;
  creationOriginEnabled.value = false;
  const changed = Boolean(creationOrigin.value);
  creationOrigin.value = '';
  error.value = '';
  void nextTick(() => searchInput.value?.focus());
  if (!changed) void loadContacts();
  return true;
}

/** @param {string} id */
function clientPath(id) {
  return `${props.mine ? '/meus-clientes' : '/clientes'}/${encodeURIComponent(id)}`;
}

/** Below 1200 px the ficha sits under the list (20-clients-users.css). */
function isStacked() {
  return globalThis.matchMedia('(max-width: 1199px)').matches;
}

/**
 * SH-05: choosing a client above a long ficha looked like nothing happened.
 * Stacked, the view and the focus go to the ficha. Side by side the person
 * stays in the list, and the ficha only comes into view if it was scrolled.
 *
 * @param {string} id @param {Promise<unknown>|undefined} reading
 */
async function revealDetail(id, reading) {
  const stacked = isStacked();
  const before = globalThis.document.activeElement;
  const show = () => {
    const title = detailTitle.value;
    if (props.selectedId !== id || selected.value?.id !== id || !title)
      return false;
    const { bottom, top } = title.getBoundingClientRect();
    const covered =
      globalThis.document.querySelector('.app-topbar')?.getBoundingClientRect()
        .bottom ?? 0;
    if (stacked || top < covered || bottom > globalThis.innerHeight)
      detailPanel.value?.scrollIntoView({ block: 'start' });
    return true;
  };
  await nextTick();
  const shown = show();
  if (shown && stacked) detailTitle.value?.focus({ preventScroll: true });
  await reading;
  await nextTick();
  if (!stacked) {
    if (!shown) show();
    return;
  }
  // The page only gets its full height once the history is read, and a client
  // outside the list has no title until then. A focus moved meanwhile stays.
  const active = globalThis.document.activeElement;
  const waiting = shown
    ? active === detailTitle.value
    : active === before || active === globalThis.document.body;
  if (waiting && show()) detailTitle.value?.focus({ preventScroll: true });
}

/** Back to the row the person came from, with the list where it was. */
async function revealList(id) {
  await nextTick();
  const region = listRegion.value;
  if (region) {
    region.scrollTop = listPosition.top;
    region.scrollLeft = listPosition.left;
  }
  globalThis.scrollTo(0, listPosition.page);
  const row = [...(region?.querySelectorAll('tr[data-contact-id]') ?? [])].find(
    (element) => element.dataset.contactId === id,
  );
  const target = row?.querySelector('a') ?? listTitle.value;
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function backToList() {
  const list = props.mine ? '/meus-clientes' : '/clientes';
  if (!props.selectedId) void revealList(selected.value?.id ?? '');
  // The same step the browser's back button takes, when the list is there.
  else if (globalThis.history.state?.back === list) router.back();
  else void router.push(list);
}

function openContact(contact, event) {
  // A link inside the row bubbles here too, before the route changes.
  listPosition = {
    page: globalThis.scrollY,
    top: listRegion.value?.scrollTop ?? 0,
    left: listRegion.value?.scrollLeft ?? 0,
  };
  if (event.target?.closest?.('a, button, input, select, textarea')) return;
  void router.push(clientPath(contact.id));
}

/** @param {string} id */
async function onGeneralClientCreated(id) {
  await router.push(`/clientes/${encodeURIComponent(id)}`);
  notify('Cliente criado.');
  if (query.value) query.value = '';
  else void loadContacts(true);
}

/** @param {unknown} cause */
function describeError(cause) {
  const status = Number(/** @type {any} */ (cause)?.status);
  if (status === 403) return 'Sem permissão para renomear este contato.';
  if (status === 409) {
    return 'O contato mudou enquanto você editava. Os dados foram recarregados.';
  }
  if (status === 400) return 'Informe um nome com até 120 caracteres.';
  if (status >= 500) return 'Serviço indisponível no momento.';
  return 'Não foi possível salvar o nome.';
}

/**
 * A reading that confirms an access gets a deadline, so a lost
 * connection ends in "Tentar novamente" and never in an empty panel.
 *
 * @param {AbortController} controller @param {boolean} limited
 */
function accessDeadline(controller, limited) {
  const deadline = { expired: false, stop() {} };
  if (!limited) return deadline;
  const timer = globalThis.setTimeout(() => {
    deadline.expired = true;
    controller.abort();
  }, ACCESS_TIMEOUT_MS);
  deadline.stop = () => globalThis.clearTimeout(timer);
  return deadline;
}

/**
 * @param {boolean} [silent]
 * @param {boolean} [withDetail] false when the client open is read apart
 */
async function loadContacts(silent = false, withDetail = true) {
  listController?.abort();
  appendController?.abort();
  appendController = undefined;
  loadingMore.value = false;
  const currentController = new AbortController();
  listController = currentController;
  if (!silent) {
    loading.value = true;
    error.value = '';
  } else if (withDetail) refreshing.value = true;
  const epoch = accessEpoch;
  const deadline = accessDeadline(
    currentController,
    listAccess.value !== 'confirmed',
  );
  try {
    const needle = query.value.trim();
    const origin = creationOrigin.value;
    const response = await requestContacts(
      needle,
      origin,
      currentController.signal,
    );
    if (listController !== currentController || epoch !== accessEpoch) return;
    if (currentController.signal.aborted) {
      if (deadline.expired) failAccess('list');
      return;
    }
    creationOriginEnabled.value = response.data.creationOriginEnabled === true;
    if (!creationOriginEnabled.value && creationOrigin.value) {
      creationOrigin.value = '';
      return;
    }
    contacts.value = response.data.items;
    totalCount.value = response.data.totalCount;
    nextCursor.value = response.data.nextCursor;
    listFiltered.value = Boolean(needle || origin);
    hasLoadedContacts.value = true;
    portfolioUnavailable.value = false;
    error.value = '';
    listEpoch = epoch;
    deadline.stop();
    confirmAccess('list');
    if (denied.value || (!withDetail && detailTarget)) return;
    const id =
      props.selectedId ||
      contacts.value.find((contact) => contact.id === selected.value?.id)?.id ||
      contacts.value[0]?.id;
    if (id) await loadContact(id, silent);
    else clearDetail();
  } catch (cause) {
    if (listController === currentController && resetUnavailableOrigin(cause))
      return;
    if (
      props.mine &&
      listController === currentController &&
      Number(cause?.status) === 403
    ) {
      firstMessageDrafts.clear();
      clearPrivateContact(null);
      portfolioUnavailable.value = true;
      return;
    }
    if (
      listController === currentController &&
      epoch === accessEpoch &&
      (cause?.name !== 'AbortError' || deadline.expired)
    ) {
      if (listAccess.value !== 'confirmed') {
        failAccess('list');
        return;
      }
      error.value = hasLoadedContacts.value
        ? 'Não foi possível atualizar os clientes. Os dados exibidos podem estar desatualizados.'
        : 'Não foi possível carregar os clientes.';
    }
  } finally {
    deadline.stop();
    if (listController === currentController) {
      refreshing.value = false;
      // After a reset meanwhile, the reading that follows ends the wait.
      if (epoch === accessEpoch) loading.value = false;
    }
  }
}

async function loadMoreContacts() {
  if (
    !nextCursor.value ||
    loadingMore.value ||
    loading.value ||
    refreshing.value
  )
    return;
  if (listAccess.value !== 'confirmed') {
    moreWanted = true;
    return;
  }
  loadingMore.value = true;
  const needle = query.value.trim();
  const origin = creationOrigin.value;
  const cursor = nextCursor.value;
  const controller = new AbortController();
  appendController = controller;
  try {
    const response = await requestContacts(
      needle,
      origin,
      controller.signal,
      cursor,
    );
    if (
      appendController !== controller ||
      controller.signal.aborted ||
      query.value.trim() !== needle ||
      creationOrigin.value !== origin
    )
      return;
    creationOriginEnabled.value = response.data.creationOriginEnabled === true;
    if (!creationOriginEnabled.value && creationOrigin.value) {
      creationOrigin.value = '';
      return;
    }
    totalCount.value = response.data.totalCount;
    contacts.value = [...contacts.value, ...response.data.items];
    nextCursor.value = response.data.nextCursor;
  } catch (cause) {
    if (appendController === controller && resetUnavailableOrigin(cause))
      return;
    if (appendController === controller && cause?.name !== 'AbortError')
      error.value = 'Não foi possível carregar mais clientes.';
  } finally {
    if (appendController === controller) loadingMore.value = false;
  }
}

/** @param {string} id @param {boolean} [silent] */
async function loadContact(id, silent = false) {
  if (!id) return;
  detailController?.abort();
  const currentController = new AbortController();
  detailController = currentController;
  detailTarget = id;
  if (!silent) {
    detailLoading.value = true;
    error.value = '';
  }
  const epoch = accessEpoch;
  const unconfirmed = detailAccess.value !== 'confirmed';
  const deadline = accessDeadline(currentController, unconfirmed);
  /** @type {Promise<unknown>|undefined} */
  let sections;
  // Everything the ficha shows is confirmed with it.
  if (unconfirmed && silent && selected.value?.id === id)
    sections = Promise.all([
      clientOrders.value?.revalidate(),
      firstMessage.value?.revalidate(),
    ]);
  try {
    const response = await request(
      `/api/v1/contacts/${encodeURIComponent(id)}`,
      {
        signal: currentController.signal,
      },
    );
    if (sections && !currentController.signal.aborted)
      await Promise.race([
        sections,
        new Promise((resolve) =>
          currentController.signal.addEventListener('abort', resolve, {
            once: true,
          }),
        ),
      ]);
    if (detailController !== currentController || epoch !== accessEpoch) return;
    if (currentController.signal.aborted) {
      if (deadline.expired) failAccess('detail');
      return;
    }
    detail.value = response.data;
    denied.value = false;
    error.value = '';
    detailEpoch = epoch;
    confirmAccess('detail');
  } catch (cause) {
    if (
      detailController === currentController &&
      (cause?.name !== 'AbortError' || deadline.expired)
    ) {
      if ([403, 404].includes(Number(cause?.status))) {
        contactUnavailable(id);
        return;
      }
      if (epoch !== accessEpoch) return;
      if (unconfirmed) {
        failAccess('detail');
        return;
      }
      error.value =
        silent && detail.value
          ? 'Não foi possível atualizar este cliente. Os dados exibidos podem estar desatualizados.'
          : 'Não foi possível carregar o contato selecionado.';
      if (!silent || detail.value?.partial) clearDetail();
    }
  } finally {
    deadline.stop();
    if (detailController === currentController && epoch === accessEpoch)
      detailLoading.value = false;
  }
}

function clearDetail() {
  detail.value = null;
  detailTarget = '';
  confirmAccess('detail');
}

/**
 * Another client: its name comes from the list at once, the rest is read.
 * @param {string} id
 */
function openDetail(id) {
  const row = contacts.value.find((contact) => contact.id === id);
  detail.value = row
    ? { contact: row, conversations: [], identities: [], partial: true }
    : null;
  settleDoubt('detail');
  // The row is only as confirmed as the list it came from.
  if (row && listAccess.value !== 'confirmed')
    doubtAccess('detail', doubt.list.since);
  return loadContact(id);
}

/**
 * One reading at a time. Resets that arrive before it starts share it; those
 * that arrive during it make its answer stale and ask for a single other one.
 *
 * @param {() => boolean} isCurrent @param {() => Promise<unknown>} read
 */
function createAccessCheck(isCurrent, read) {
  let timer = 0;
  let reading = false;
  function stop() {
    if (timer) globalThis.clearTimeout(timer);
    timer = 0;
  }
  function schedule() {
    if (disposed || timer || reading) return;
    timer = globalThis.setTimeout(run, ACCESS_COALESCE_MS);
  }
  async function run() {
    stop();
    if (disposed || reading || isCurrent()) return;
    const epoch = accessEpoch;
    reading = true;
    try {
      await read();
    } finally {
      reading = false;
    }
    if (epoch !== accessEpoch) schedule();
  }
  return { run, schedule, stop };
}
const listCheck = createAccessCheck(
  () => listEpoch === accessEpoch || portfolioUnavailable.value,
  () => loadContacts(true, false),
);
const detailCheck = createAccessCheck(
  () => detailEpoch === accessEpoch || !detailTarget,
  () => loadContact(detailTarget, true),
);

/** WAP-T02-07: runs synchronously with the reset. */
function suspendAccess() {
  accessEpoch++;
  // The two checks below read all that a pending refresh would.
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  refreshTimer = 0;
  moreWanted ||= loadingMore.value;
  appendController?.abort();
  appendController = undefined;
  loadingMore.value = false;
  if (contacts.value.length) doubtAccess('list');
  if (detail.value) doubtAccess('detail');
  clientOrders.value?.invalidate();
  firstMessage.value?.invalidate();
  listCheck.schedule();
  detailCheck.schedule();
}

/**
 * Starts the grace. A doubt already open keeps its own deadline, so resets in
 * a row cannot hold unconfirmed content on the screen.
 *
 * @param {'list'|'detail'} part @param {number} [since]
 */
function doubtAccess(part, since = performance.now()) {
  const open = doubt[part];
  if (open.access.value !== 'confirmed') return;
  open.access.value = 'checking';
  open.since = since;
  const left = since + ACCESS_GRACE_MS - performance.now();
  if (left <= 0) hideAccess(part);
  else open.timer = globalThis.setTimeout(hideAccess, left, part);
}

/** @param {'list'|'detail'} part */
function settleDoubt(part) {
  globalThis.clearTimeout(doubt[part].timer);
  doubt[part].access.value = 'confirmed';
}

/** @param {'list'|'detail'} part @param {'hidden'|'failed'} [state] */
function hideAccess(part, state = 'hidden') {
  const { access, timer } = doubt[part];
  globalThis.clearTimeout(timer);
  if (['confirmed', 'checking'].includes(access.value)) {
    pageScroll = globalThis.scrollY;
    const element = /** @type {any} */ (globalThis.document.activeElement);
    const inside = element?.closest?.('.list-body, .client-body');
    if (inside && inside.matches('.list-body') === (part === 'list'))
      heldFocus = {
        element,
        part,
        start: element.selectionStart ?? null,
        end: element.selectionEnd ?? null,
      };
  }
  access.value = state;
}

/** @param {'list'|'detail'} part */
function confirmAccess(part) {
  const before = doubt[part].access.value;
  if (before === 'confirmed') return;
  settleDoubt(part);
  // Confirmed within the grace: nothing on the screen changed.
  if (before !== 'checking') void restoreFocus(part, before === 'failed');
  if (part === 'list' && moreWanted) {
    moreWanted = false;
    void loadMoreContacts();
  }
}

/** Nobody moved the focus since its field was hidden. */
function isFocusWaiting() {
  return [heldFocus?.element, globalThis.document.body].includes(
    globalThis.document.activeElement,
  );
}

/** @param {'list'|'detail'} part */
function failAccess(part) {
  hideAccess(part, 'failed');
  void nextTick(() => {
    // Nothing to type into for now: the way on is the retry in its place.
    if (heldFocus?.part === part && isFocusWaiting())
      privateArea.value
        ?.querySelector(`[data-access-retry="${part}"]`)
        ?.focus();
  });
}

/**
 * @param {'list'|'detail'} part
 * @param {boolean} collapsed the content had given its place to the retry
 */
async function restoreFocus(part, collapsed) {
  await nextTick();
  if (collapsed) globalThis.scrollTo(0, pageScroll);
  if (heldFocus?.part !== part || doubt[part].access.value !== 'confirmed')
    return;
  const { element, start, end } = heldFocus;
  const waiting = isFocusWaiting();
  heldFocus = null;
  if (!waiting) return;
  if (element.isConnected) {
    element.focus({ preventScroll: true });
    if (start !== null) element.setSelectionRange(start, end);
  }
  if (globalThis.document.activeElement !== element)
    (part === 'list' ? listTitle : detailTitle).value?.focus({
      preventScroll: true,
    });
}

async function retryAccess() {
  if (accessRetrying.value) return;
  accessRetrying.value = true;
  try {
    await Promise.all([
      listAccess.value === 'failed' && listCheck.run(),
      detailAccess.value === 'failed' && detailCheck.run(),
    ]);
  } finally {
    accessRetrying.value = false;
  }
}

/** "Tentar novamente" beside the alert also asks for a refused client again. */
function retryAlert() {
  denied.value = false;
  void loadContacts(true);
}

async function retryInitialLoad() {
  await loadContacts();
  await nextTick();
  heading.value?.focus();
}

function clearSearch() {
  query.value = '';
  void nextTick(() => searchInput.value?.focus());
}

function clearFilters() {
  creationOrigin.value = '';
  clearSearch();
}

async function openRename() {
  if (!selected.value) return;
  draftName.value = selected.value?.displayName ?? '';
  renameBase.value = {
    contactId: selected.value.id,
    expectedVersion: selected.value.version,
  };
  renameConflict.value = false;
  renameCurrentKnown.value = false;
  error.value = '';
  renaming.value = true;
  await nextTick();
  nameInput.value?.focus();
}

async function refreshConflictName() {
  const base = renameBase.value;
  const contactId = base?.contactId;
  if (!contactId) return;
  try {
    const response = await request(
      `/api/v1/contacts/${encodeURIComponent(contactId)}`,
    );
    if (renameBase.value !== base) return;
    detail.value = { ...detail.value, contact: response.data.contact };
    renameCurrentKnown.value = true;
  } catch (cause) {
    if (renameBase.value !== base) return;
    if ([403, 404].includes(Number(cause?.status)))
      contactUnavailable(contactId);
    else renameCurrentKnown.value = false;
  }
}

async function cancelRename() {
  const hadConflict = renameConflict.value;
  const contactId = renameBase.value?.contactId;
  renaming.value = false;
  renameBase.value = null;
  renameConflict.value = false;
  renameCurrentKnown.value = false;
  if (hadConflict && contactId) await loadContact(contactId, true);
  await nextTick();
  renameTrigger.value?.focus();
}

async function saveName() {
  const base = renameBase.value;
  if (
    !base ||
    selected.value?.id !== base.contactId ||
    busy.value ||
    renameConflict.value
  )
    return;
  busy.value = true;
  const controller = new AbortController();
  commandController = controller;
  error.value = '';
  actionMessage.value = '';
  try {
    await request(
      `/api/v1/contacts/${encodeURIComponent(base.contactId)}/name`,
      {
        body: {
          displayName: draftName.value.trim(),
          expectedVersion: base.expectedVersion,
          reason: 'Nome do contato ajustado na ficha do cliente',
        },
        method: 'POST',
        signal: controller.signal,
      },
    );
    if (renameBase.value !== base || commandController !== controller) return;
    actionMessage.value = 'Nome do contato atualizado.';
    renaming.value = false;
    renameBase.value = null;
    await loadContacts(true);
    await nextTick();
    renameTrigger.value?.focus();
  } catch (cause) {
    if (renameBase.value !== base || commandController !== controller) return;
    if ([403, 404].includes(Number(cause?.status))) {
      contactUnavailable(base.contactId);
    } else if (Number(cause?.status) === 409) {
      renameConflict.value = true;
      await refreshConflictName();
      await nextTick();
      nameInput.value?.focus();
    } else {
      error.value = describeError(cause);
    }
  } finally {
    if (commandController === controller) busy.value = false;
  }
}

/**
 * CP-25: the registration form saved. Show the answer at once, then reload
 * the list so its "Cadastro completo" mark follows. With `partial` only the
 * phone and e-mail were saved; the form stays open and says so itself.
 *
 * @param {Record<string, any>} patch @param {boolean} [partial]
 */
function onRegistrationSaved(patch, partial = false) {
  const current = detail.value?.contact;
  if (current?.id !== patch.id) return;
  if (current?.id === patch.id) {
    const changes = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    detail.value = { ...detail.value, contact: { ...current, ...changes } };
  }
  if (patch.registrationStatus) {
    contacts.value = contacts.value.map((contact) =>
      contact.id === patch.id
        ? { ...contact, registrationStatus: patch.registrationStatus }
        : contact,
    );
  }
  if (!partial) actionMessage.value = 'Cadastro do cliente salvo.';
  void loadContacts(true);
}

/** @param {Record<string, any>} data */
function onRegistrationLoaded(data) {
  if (data?.contact?.id && data.contact.id === selected.value?.id)
    detail.value = { ...detail.value, contact: data.contact };
}

/** Collapses bursts of live events into one silent refresh. */
function scheduleLiveRefresh() {
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  refreshTimer = globalThis.setTimeout(() => {
    refreshTimer = 0;
    void loadContacts(true);
  }, LIVE_REFRESH_DELAY_MS);
}

/**
 * WAP-T02-07: a lost access, another person or leaving drops every projection.
 * @param {string|null} [lostContactId]
 */
function clearPrivateContact(lostContactId = selected.value?.id) {
  // Design §4: a lost or unknown access takes that client's draft with it.
  if (lostContactId) firstMessageDrafts.delete(lostContactId);
  const focused = globalThis.document.activeElement;
  const hadPrivateContent = contacts.value.length > 0 || detail.value !== null;
  for (const controller of [
    listController,
    detailController,
    appendController,
    commandController,
  ])
    controller?.abort();
  listController = undefined;
  detailController = undefined;
  appendController = undefined;
  commandController = undefined;
  listCheck.stop();
  detailCheck.stop();
  const focusWasPrivate = Boolean(privateArea.value?.contains(focused));
  heldFocus = null;
  moreWanted = false;
  settleDoubt('list');
  settleDoubt('detail');
  detailTarget = '';
  contacts.value = [];
  detail.value = null;
  totalCount.value = 0;
  nextCursor.value = null;
  loading.value = false;
  loadingMore.value = false;
  detailLoading.value = false;
  refreshing.value = false;
  busy.value = false;
  linking.value = false;
  linkAttempt = undefined;
  renaming.value = false;
  draftName.value = '';
  renameBase.value = null;
  renameConflict.value = false;
  renameCurrentKnown.value = false;
  actionMessage.value = '';
  error.value = '';
  firstMessageEpoch.value++;
  // A live reset can arrive during route entry. Keep focus on surviving
  // controls, including the title on entry. Revocation can also arrive while
  // focus is already on the body, for example after disabling pagination.
  void nextTick(() => {
    if (
      focusWasPrivate ||
      (document.activeElement === document.body &&
        (hadPrivateContent || (focused && !focused.isConnected)))
    )
      (searchInput.value ?? heading.value)?.focus({ preventScroll: true });
  });
}

/** @param {string} [contactId] */
function contactUnavailable(contactId = selected.value?.id) {
  clearPrivateContact(contactId);
  denied.value = true;
  // The rows went with it; what is still allowed comes from a new reading.
  accessEpoch++;
  hideAccess('list');
  void loadContacts(true, false);
}

/** A common registration may stay readable after its private channel was revoked.
 * @param {Record<string, any>} event */
function invalidateContactRelations(event) {
  const contactId = event.contactId;
  if (contactId && contactId !== selected.value?.id) return;
  listController?.abort();
  listController = undefined;
  appendController?.abort();
  appendController = undefined;
  detailController?.abort();
  detailController = undefined;
  loadingMore.value = false;
  if (detail.value)
    detail.value = { ...detail.value, conversations: [], identities: [] };
  contacts.value = contacts.value.map((contact) =>
    !contactId || contact.id === contactId
      ? { ...contact, identities: [] }
      : contact,
  );
}

watch(
  () => props.selectedId,
  (id, previous) => {
    firstMessageEpoch.value++;
    denied.value = false;
    if (!id) {
      // Back to the list, by the button, the browser or the menu.
      if (!detail.value) void loadContacts(true);
      if (isStacked()) void revealList(previous);
      return;
    }
    if (id !== renameBase.value?.contactId) {
      renaming.value = false;
      renameBase.value = null;
      renameConflict.value = false;
    }
    void revealDetail(
      id,
      id !== selected.value?.id ? openDetail(id) : undefined,
    );
  },
);
function onboardingKey() {
  const id = sessionUser.value?.id;
  return id ? `${ONBOARDING_DISMISSED_KEY}:${id}` : '';
}
function readOnboardingDismissed() {
  const key = onboardingKey();
  try {
    onboardingDismissed.value = Boolean(
      key && globalThis.localStorage?.getItem(key) === 'true',
    );
  } catch {
    onboardingDismissed.value = false;
  }
}
function dismissOnboarding() {
  onboardingDismissed.value = true;
  const key = onboardingKey();
  try {
    if (key) globalThis.localStorage?.setItem(key, 'true');
  } catch {
    // Dismissed for this visit when browser storage is unavailable.
  }
  void nextTick(() => heading.value?.focus());
}
let whatsappController;
/** Read-only: the line's state decides the banner; no failure is shown. */
async function loadPersonalWhatsApp() {
  whatsappController?.abort();
  personalWhatsApp.value = null;
  if (!props.mine || !hasLoadedContacts.value || portfolioUnavailable.value)
    return;
  const controller = new AbortController();
  whatsappController = controller;
  try {
    const response = await request('/api/v1/me/whatsapp', {
      signal: controller.signal,
    });
    if (whatsappController === controller)
      personalWhatsApp.value = response.data ?? null;
  } catch {
    if (whatsappController === controller) personalWhatsApp.value = null;
  }
}
onMounted(() => {
  heading.value?.focus();
  readOnboardingDismissed();
  void loadContacts();
});
watch(
  () => props.mine && hasLoadedContacts.value && !portfolioUnavailable.value,
  () => void loadPersonalWhatsApp(),
);
watch(
  liveEvent,
  (event) => {
    if (!event) return;
    if (event.reset) {
      suspendAccess();
      return;
    }
    ordersEvent.value = event;
    if (event.type === 'inbox.contact.changed')
      invalidateContactRelations(event);
    else if (
      event.type === 'identity.user.changed' &&
      (!event.userId || event.userId === sessionUser.value?.id)
    )
      firstMessageEpoch.value++;
    scheduleLiveRefresh();
  },
  { flush: 'sync' },
);
watch(
  () => sessionUser.value?.id ?? null,
  (id, previous) => {
    firstMessageDrafts.clear();
    firstMessageEpoch.value++;
    if (id && previous) {
      // Another person in this tab: nothing read or typed before stays.
      accessEpoch++;
      clearPrivateContact(null);
      denied.value = false;
      loading.value = true;
      if (query.value || creationOrigin.value) {
        query.value = '';
        creationOrigin.value = '';
      } else void loadContacts();
    }
    readOnboardingDismissed();
    void loadPersonalWhatsApp();
  },
  { flush: 'sync' },
);
watch([query, creationOrigin], () => {
  listController?.abort();
  appendController?.abort();
  loadingMore.value = false;
  nextCursor.value = null;
  if (searchTimer) globalThis.clearTimeout(searchTimer);
  searchTimer = globalThis.setTimeout(() => {
    searchTimer = 0;
    void loadContacts();
  }, 300);
});
onBeforeUnmount(() => {
  disposed = true;
  // Leaving the view drops the whole draft map with it.
  clearPrivateContact(null);
  whatsappController?.abort();
  if (searchTimer) globalThis.clearTimeout(searchTimer);
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
});
</script>

<template>
  <div class="page">
    <header class="page-heading">
      <div>
        <h1 ref="heading" tabindex="-1">
          {{ mine ? 'Meus clientes' : 'Clientes' }}
        </h1>
        <p>
          Clientes, canais de contato e histórico de atendimento, atualizados
          automaticamente.
        </p>
      </div>
      <RouterLink
        v-if="mine || sessionUser?.functionName === 'Vendedor'"
        class="clients-switch"
        :to="mine ? '/clientes' : '/meus-clientes'"
      >
        {{ mine ? 'Vincular cliente existente' : 'Meus clientes' }}
      </RouterLink>
    </header>

    <section
      v-if="mine && showOnboarding"
      class="surface"
      aria-labelledby="portfolio-onboarding-title"
    >
      <h2 id="portfolio-onboarding-title">Atenda com seu WhatsApp</h2>
      <p>Você pode organizar sua carteira antes de conectar a linha.</p>
      <div class="inline-actions">
        <RouterLink to="/conta#my-whatsapp-title"
          >Configurar Meu WhatsApp</RouterLink
        >
        <button type="button" @click="dismissOnboarding">Agora não</button>
      </div>
    </section>

    <div v-if="!portfolioUnavailable" class="filter-bar">
      <PortfolioCreate v-if="mine" @created="onClientCreated" />
      <NewClient
        v-else-if="sessionUser?.functionName === 'Vendedor'"
        @created="onGeneralClientCreated"
      />
      <div class="search-control">
        <label for="client-search">{{
          mine
            ? 'Buscar cliente por nome'
            : 'Buscar cliente por nome ou telefone'
        }}</label>
        <div class="search-field">
          <input
            id="client-search"
            ref="searchInput"
            v-model="query"
            type="search"
          />
          <button
            v-if="query"
            type="button"
            aria-label="Limpar busca"
            @click="clearSearch"
          >
            Limpar
          </button>
        </div>
      </div>
      <div v-if="creationOriginEnabled" class="search-control origin-control">
        <label for="client-origin">Origem do cadastro</label>
        <select id="client-origin" v-model="creationOrigin">
          <option value="">Todas as origens</option>
          <option value="manual">Manual</option>
          <option value="inbound">Contato recebido</option>
        </select>
      </div>
      <p
        class="filter-summary"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <template v-if="loading || refreshing">Carregando contatos…</template>
        <template v-else-if="[listAccess, detailAccess].includes('hidden')"
          >Conferindo seu acesso…</template
        >
        <template v-else-if="listAccess === 'failed'"
          >Lista não atualizada</template
        >
        <template v-else
          >{{ filtered.length }} exibidos · {{ totalCount }} contatos</template
        >
      </p>
    </div>

    <div v-if="alertText && hasLoadedContacts" role="alert" class="audit-note">
      <p>{{ alertText }}</p>
      <button type="button" :disabled="refreshing" @click="retryAlert">
        Tentar novamente
      </button>
    </div>
    <p v-if="actionMessage" role="status" class="audit-note">
      {{ actionMessage }}
    </p>
    <section
      v-if="mine && portfolioUnavailable"
      class="surface empty-list"
      aria-labelledby="portfolio-unavailable-title"
    >
      <h2 id="portfolio-unavailable-title">Carteira indisponível</h2>
      <p>Meus clientes não está disponível para sua conta.</p>
    </section>
    <div v-else-if="loading" class="loading-state" role="status">
      Carregando contatos…
    </div>
    <section
      v-else-if="error && !hasLoadedContacts"
      class="surface empty-list"
      role="alert"
    >
      <h2>Clientes indisponíveis</h2>
      <p>{{ error }}</p>
      <button type="button" @click="retryInitialLoad">Tentar novamente</button>
    </section>
    <div v-else ref="privateArea" class="clients-layout">
      <section class="surface list-panel" aria-labelledby="portfolio-title">
        <div class="panel-head">
          <h2 id="portfolio-title" ref="listTitle" tabindex="-1">
            Lista de clientes
          </h2>
          <p>Ordenados pela atualização cadastral</p>
        </div>
        <div v-if="listAccess === 'failed'" class="access-failed" role="alert">
          <p>
            Não foi possível atualizar a lista agora. Ela fica oculta até
            conferirmos seu acesso.
          </p>
          <button
            type="button"
            data-access-retry="list"
            :aria-disabled="accessRetrying || undefined"
            @click="retryAccess"
          >
            {{ accessRetrying ? 'Conferindo…' : 'Tentar novamente' }}
          </button>
        </div>
        <div
          v-show="listAccess !== 'failed'"
          class="list-body"
          :class="{ 'access-hidden': listHidden }"
          :inert="listHidden || undefined"
        >
          <p v-if="filtered.length" class="table-scroll-hint">
            Deslize a tabela para ver todas as colunas.
          </p>
          <div
            v-if="filtered.length"
            ref="listRegion"
            class="table-wrap list-scroll"
            role="region"
            tabindex="0"
            aria-label="Clientes; role horizontalmente para ver todas as colunas"
          >
            <table class="data-table">
              <thead>
                <tr>
                  <th scope="col">Contato</th>
                  <th scope="col">Telefone e canais</th>
                  <th v-if="creationOriginEnabled" scope="col">
                    Origem do cadastro
                  </th>
                  <th scope="col">Situação</th>
                  <th scope="col">Última atividade</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="contact in filtered"
                  :key="contact.id"
                  class="clickable-row"
                  :data-contact-id="contact.id"
                  :data-selected="selected?.id === contact.id"
                  @click="openContact(contact, $event)"
                >
                  <td>
                    <RouterLink
                      class="row-link"
                      :to="clientPath(contact.id)"
                      :aria-current="
                        selected?.id === contact.id ? 'true' : undefined
                      "
                    >
                      {{ contact.label }}
                    </RouterLink>
                    <span
                      v-if="contact.registrationStatus === 'complete'"
                      class="registration-mark"
                      >Cadastro completo</span
                    >
                  </td>
                  <td>
                    <span v-if="contact.phone">{{
                      formatPhoneNumber(contact.phone)
                    }}</span>
                    <span v-if="contact.phoneSource === 'site_unverified'">
                      · informado no site · não confirmado
                    </span>
                    {{
                      contact.identities
                        .map((identity) =>
                          identity.channel === 'site_chat'
                            ? 'Chat do site'
                            : CHANNEL_LABELS[identity.channel],
                        )
                        .join(', ') ||
                      (contact.phone ? '· sem canal' : 'Sem canal')
                    }}
                  </td>
                  <td v-if="creationOriginEnabled">
                    {{ creationOriginLabel(contact.creationOrigin) }}
                  </td>
                  <td>{{ contact.provisional ? 'Provisório' : 'Canônico' }}</td>
                  <td>{{ dateTimeBR(contact.latestActivityAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else-if="listFiltered" class="empty-list">
            <h3>Nenhum contato encontrado</h3>
            <p>Revise a busca e os filtros informados.</p>
            <button type="button" @click="clearFilters">
              Mostrar todos os clientes
            </button>
          </div>
          <div v-else-if="mine" class="empty-list">
            <h3>Sua carteira ainda está vazia</h3>
            <p>
              Use “Novo cliente” para cadastrar alguém ou “Vincular cliente
              existente” para trazer um cadastro que já está em Clientes.
            </p>
          </div>
          <div v-else class="empty-list">
            <h3>Nenhum cliente por aqui ainda</h3>
            <p>
              Quem conversa pela Caixa de Entrada aparece nesta lista
              automaticamente.
            </p>
          </div>
          <button
            v-if="nextCursor"
            type="button"
            :disabled="loadingMore"
            @click="loadMoreContacts"
          >
            {{ loadingMore ? 'Carregando…' : 'Carregar mais clientes' }}
          </button>
        </div>
      </section>

      <section
        v-if="selected"
        ref="detailPanel"
        class="surface client-panel"
        :aria-labelledby="detailHidden ? undefined : `client-${selected.id}`"
      >
        <div
          v-if="detailAccess === 'failed'"
          class="access-failed"
          role="alert"
        >
          <h2>Não foi possível conferir este cliente agora</h2>
          <p>
            Os dados ficam ocultos até conferirmos seu acesso. O que você estava
            digitando continua guardado enquanto esta tela estiver aberta.
          </p>
          <button
            type="button"
            data-access-retry="detail"
            :aria-disabled="accessRetrying || undefined"
            @click="retryAccess"
          >
            {{ accessRetrying ? 'Conferindo…' : 'Tentar novamente' }}
          </button>
        </div>
        <p v-else-if="detailAccess === 'hidden'" class="access-waiting">
          Conferindo seu acesso a este cliente…
        </p>
        <div
          v-show="detailAccess !== 'failed'"
          class="client-body"
          :class="{ 'access-hidden': detailHidden }"
          :inert="detailHidden || undefined"
        >
          <button type="button" class="back-to-list" @click="backToList">
            <AppIcon name="back" />Voltar à lista de clientes
          </button>
          <div class="client-head">
            <form
              v-if="renaming"
              class="rename-form"
              @submit.prevent="saveName"
            >
              <h2 :id="`client-${selected.id}`" class="sr-only">
                {{ selected.label }}
              </h2>
              <label :for="`client-name-${selected.id}`">Nome do contato</label>
              <input
                :id="`client-name-${selected.id}`"
                ref="nameInput"
                v-model="draftName"
                type="text"
                maxlength="120"
                placeholder="Sem nome definido"
              />
              <div v-if="renameConflict" class="audit-note" role="alert">
                <p>
                  O nome mudou enquanto você editava. Seu texto foi mantido.
                </p>
                <p v-if="renameCurrentKnown">
                  Nome atual: {{ selected.label }}. Cancele e abra a edição
                  novamente para revisar antes de salvar.
                </p>
                <p v-else>
                  Não foi possível consultar o nome atual. Consulte novamente ou
                  cancele para atualizar.
                </p>
                <button type="button" @click="refreshConflictName">
                  Consultar nome atual
                </button>
              </div>
              <div class="inline-actions">
                <button
                  type="submit"
                  class="primary"
                  :disabled="busy || renameConflict"
                >
                  Salvar nome
                </button>
                <button type="button" :disabled="busy" @click="cancelRename">
                  Cancelar
                </button>
              </div>
            </form>
            <template v-else>
              <div class="client-title-row">
                <h2
                  :id="`client-${selected.id}`"
                  ref="detailTitle"
                  tabindex="-1"
                >
                  {{ selected.label }}
                </h2>
                <button
                  v-if="!detail.partial"
                  ref="renameTrigger"
                  type="button"
                  class="link-button"
                  @click="openRename"
                >
                  Editar nome
                </button>
              </div>
              <button
                v-if="
                  !mine &&
                  !detail.partial &&
                  sessionUser?.functionName === 'Vendedor'
                "
                type="button"
                :disabled="linking"
                @click="linkSelected"
              >
                {{ linking ? 'Vinculando…' : 'Vincular à minha carteira' }}
              </button>
            </template>
          </div>
          <div v-if="detailLoading" class="loading-state" role="status">
            Carregando histórico…
          </div>
          <template v-else>
            <p v-if="selected.shared" class="audit-note">
              Este cadastro é compartilhado. Alterações nos dados comuns também
              aparecem para outras pessoas vinculadas; conversas e pedidos
              mantêm suas próprias permissões.
            </p>
            <dl class="client-facts client-facts--single">
              <div v-if="creationOriginEnabled">
                <dt>Origem do cadastro</dt>
                <dd>{{ creationOriginLabel(selected.creationOrigin) }}</dd>
              </div>
              <div>
                <dt>Cadastrado em</dt>
                <dd>{{ dateTimeBR(selected.createdAt) }}</dd>
              </div>
              <div v-if="selected.phone">
                <dt>Telefone informado</dt>
                <dd>
                  {{ formatPhoneNumber(selected.phone) }}
                  <span v-if="selected.phoneSource === 'site_unverified'">
                    · informado no site · não confirmado
                  </span>
                </dd>
              </div>
              <div v-if="selected.email">
                <dt>E-mail</dt>
                <dd>{{ selected.email }}</dd>
              </div>
            </dl>

            <ClientRegistration
              :key="selected.id"
              :contact="selected"
              @saved="onRegistrationSaved"
              @loaded="onRegistrationLoaded"
              @unavailable="contactUnavailable()"
            />

            <ClientOrders
              v-if="mine"
              ref="clientOrders"
              :key="selected.id"
              :contact="selected"
            />

            <ClientFirstMessage
              v-if="mine"
              ref="firstMessage"
              :key="`${selected.id}:${firstMessageEpoch}`"
              :contact="selected"
              :drafts="firstMessageDrafts"
            />

            <div class="panel-head subsection-heading">
              <h3>Canais de contato</h3>
            </div>
            <ul class="history-list contact-channels">
              <li v-for="identity in detail.identities" :key="identity.id">
                <template v-if="identity.kind !== 'phone'">
                  <strong>{{
                    identity.channel === 'site_chat'
                      ? 'Chat do site'
                      : (CHANNEL_LABELS[identity.channel] ?? identity.channel)
                  }}</strong>
                  <span v-if="identity.channel !== 'site_chat'">{{
                    identity.displayHandle ?? identity.externalId
                  }}</span>
                </template>
                <dl v-if="identity.kind === 'phone'" class="contact-phone">
                  <div>
                    <dt>Telefone</dt>
                    <dd>{{ formatPhoneNumber(identity.externalId) }}</dd>
                  </div>
                </dl>
              </li>
            </ul>

            <div class="panel-head subsection-heading">
              <h3>Conversas</h3>
            </div>
            <ul v-if="detail.conversations.length" class="history-list">
              <li
                v-for="conversation in detail.conversations"
                :key="conversation.id"
              >
                <RouterLink
                  :to="`/inbox/${encodeURIComponent(conversation.id)}`"
                  >{{ CHANNEL_LABELS[conversation.channel] }}</RouterLink
                >
                <span>{{ conversationLabel(conversation) }}</span>
                <small
                  >Última mensagem em
                  {{ dateTimeBR(conversation.lastMessageAt) }}</small
                >
              </li>
            </ul>
            <p v-else class="empty-list">Nenhuma conversa associada.</p>
          </template>
        </div>
      </section>
      <section v-else-if="detailLoading" class="surface empty-list">
        <p role="status">Carregando cliente…</p>
      </section>
      <section v-else class="surface empty-list" aria-live="polite">
        <h2>Selecione um contato</h2>
        <p>Identidades e conversas aparecerão aqui.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.clickable-row {
  cursor: pointer;
}

/* WAP-T02-07: gone from the screen and from the accessibility tree, with its
   place kept so the page does not move. */
.access-hidden,
.access-hidden :deep(*) {
  visibility: hidden;
}

.client-panel {
  scroll-margin-block-start: calc(var(--topbar-block-size) + var(--space-4));
}

.row-link {
  scroll-margin-block: calc(var(--topbar-block-size) + var(--space-4));
}

/* Takes no room and follows the scroll: the ficha is longer than the screen. */
.access-waiting {
  position: sticky;
  inset-block-start: calc(var(--topbar-block-size) + var(--space-5));
  block-size: 0;
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.access-failed {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
}

.access-failed h2,
.access-failed p {
  margin: 0;
}

.access-failed h2 {
  font-size: var(--text-base);
}

.access-failed p {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

/* Only where the ficha sits under the list. */
.back-to-list {
  display: none;
}

@media (max-width: 1199px) {
  .back-to-list {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-block-size: var(--target-min);
    margin-block-end: var(--space-4);
  }
}

/* 44 px only for fingers: on a notebook it stays an inline link. */
@media (pointer: coarse) {
  .clients-switch {
    display: inline-flex;
    align-items: center;
    min-block-size: var(--target-min);
  }
}
</style>

<style scoped>
.client-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem 1rem;
}

.client-title-row .link-button {
  flex: none;
}

.client-facts--single {
  grid-template-columns: minmax(0, 1fr);
}

.origin-control {
  flex: 0 1 15rem;
}

.contact-phone {
  display: grid;
  gap: 0.25rem;
  margin: 0.35rem 0 0;
}

.contact-phone dt {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}

.contact-phone dd {
  margin: 0.1rem 0 0;
  font-size: var(--text-sm);
  font-weight: 600;
}

.contact-channels li {
  padding-inline-start: 0;
  border-inline-start: 0;
}

/* CP-26: only a complete registration is marked, so the list stays quiet. */
.registration-mark {
  display: block;
  margin-block-start: 0.2rem;
  color: var(--status-success-text);
  font-size: var(--text-xs);
  font-weight: 600;
}
</style>
