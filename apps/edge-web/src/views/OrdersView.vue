<script setup>
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import AppIcon from '../components/AppIcon.vue';
import FilterSheet from '../components/FilterSheet.vue';
import FilterChip from '../components/FilterChip.vue';
import AppHint from '../components/AppHint.vue';
import OrderReceiptPreview from '../components/order/OrderReceiptPreview.vue';
import OrderCutMapMembership from '../components/order/OrderCutMapMembership.vue';
import OrderCutMapPreview from '../components/order/OrderCutMapPreview.vue';
import OrderDeliveryConfirm from '../components/order/OrderDeliveryConfirm.vue';
import OrderListActions from '../components/order/OrderListActions.vue';
import OrderListDeadline from '../components/order/OrderListDeadline.vue';
import OrderPortfolioOverview from '../components/order/OrderPortfolioOverview.vue';
import { commandKey, request } from '../lib/api-client.js';
import { normalizePhone } from '../lib/contact-registration.js';
import { dateTimeBR, formatPhoneNumber } from '../lib/format.js';
import { openDialog } from '../lib/ui.js';
import { downloadPdf, getOrderPdf, pdfFile } from '../lib/order-pdf.js';
import {
  amountLabel,
  deliveryDue,
  elapsedSince,
  fichaPrintedLabel,
  isStoreOrder,
  missingHeadline,
  orderStatusLabel,
  STORE_ORIGIN_LABEL,
  storeConfirmationLabel,
  storeFichaPending,
  storeProductLabel,
} from '../lib/order-format.js';
import {
  DELIVERY_FILTERS,
  historyPosition,
  holdRow,
  MINE_FILTER,
  ORDERS_PATH,
  ordersAddress,
  ordersAddressKey,
  PRODUCTION_FILTER,
  readOrdersAddress,
  rememberOrdersVisit,
  rowInView,
  rowPlace,
  STORE_FILTER,
  takeOrdersVisit,
} from '../lib/orders-list-state.js';

const LIVE_REFRESH_DELAY_MS = 250;
const SEARCH_DELAY_MS = 300;
const INVALID_MANUAL_PHONE = 'Informe um telefone brasileiro válido com DDD.';
const PAGE_SIZE = 25;
// PED-02: coming back reads again at most eight pages, never the whole list.
const RESTORE_LIMIT = 8 * PAGE_SIZE;

const PORTFOLIO_GROUPS = [
  { id: 'late', label: 'Atrasados' },
  { id: 'week', label: 'Próximos 7 dias' },
  { id: 'later', label: 'Mais adiante' },
  { id: 'no-date', label: 'Sem data de entrega' },
  { id: 'delivered', label: 'Entregues' },
];
const PRODUCTION_STEPS = {
  arte: {
    label: 'Na arte',
    action: 'Enviar para produção',
    next: 'producao',
    icon: 'brush',
  },
  producao: {
    label: 'Na produção',
    action: 'Marcar como pronto',
    next: 'pronto',
    icon: 'scissors',
  },
  pronto: {
    label: 'Pronto',
    action: 'Marcar como entregue',
    next: 'delivered',
    icon: 'package',
  },
};
/** @param {string} label @param {string} value */
const filterOption = (label, value) => Object.freeze({ label, value });
// RFC 024 (PLI-09): three chips answer the daily questions; the eight filters
// stay, grouped in the "Filtros" sheet. The choice is still a single one, and
// "Pendentes" and "Confirmados" no longer repeat the groups (PLI-03) up front.
const QUICK_FILTERS = Object.freeze([
  filterOption('Todos', ''),
  filterOption('Meus pendentes', MINE_FILTER),
  filterOption('Prontos para produção', PRODUCTION_FILTER),
]);
const FILTER_GROUPS = Object.freeze([
  Object.freeze({
    legend: 'Situação',
    options: Object.freeze([
      filterOption('Todos', ''),
      filterOption('Pendentes', 'pendente'),
      filterOption('Confirmados', 'confirmado'),
    ]),
  }),
  Object.freeze({
    legend: 'Responsável',
    options: Object.freeze([filterOption('Meus pendentes', MINE_FILTER)]),
  }),
  Object.freeze({
    legend: 'Origem',
    options: Object.freeze([filterOption(STORE_ORIGIN_LABEL, STORE_FILTER)]),
  }),
  Object.freeze({
    legend: 'Entrega',
    options: Object.freeze([
      filterOption('Entrega atrasada', 'atrasada'),
      filterOption('Próximas entregas', 'proxima'),
    ]),
  }),
  Object.freeze({
    legend: 'Produção',
    options: Object.freeze([
      filterOption('Prontos para produção', PRODUCTION_FILTER),
    ]),
  }),
]);
const FILTER_LABELS = new Map(
  FILTER_GROUPS.flatMap((group) =>
    group.options.map((option) => [option.value, option.label]),
  ),
);
const QUICK_VALUES = new Set(QUICK_FILTERS.map((option) => option.value));

const liveEvent = inject('liveEvent', ref(null));
const sessionUser = inject('sessionUser', ref(null));
const notify = inject('notify', () => {});
const isAdmin = computed(
  () => sessionUser.value?.capabilities?.includes('COMMERCIAL_ADMIN') === true,
);
const router = useRouter();
const route = useRoute();
const heading = ref(null);
const newOrderDialog = ref(null);
const contactQuery = ref('');
const contactSearchInput = ref(null);
const contactOptions = ref([]);
const newPhoneMatches = ref([]);
const newPhoneSearching = ref(false);
const selectedContact = ref(null);
const newContactName = ref('');
const newContactPhone = ref('');
const manualPhoneInput = ref(null);
const normalizedNewPhone = computed(() =>
  normalizePhone(newContactPhone.value.trim()),
);
const newContactEmail = ref('');
const createErrorAlert = ref(null);
const unverifiedPhoneNotice = ref(null);
const contactSearching = ref(false);
const orderCreating = ref(false);
const createError = ref('');
let contactController;
let contactSearchTimer = 0;
let newPhoneController;
let newPhoneSearchTimer = 0;
const newPhoneChecked = ref(false);
let contactCreateKey = '';
let detailsUpdateKey = '';
let orderCreateKey = '';
// PED-02: coming back from an order, the list returns as it was; any other way
// in starts from what the address says (LOJ-31, Painel links) with no search.
const visitor = sessionUser.value?.id;
const kept = takeOrdersVisit(visitor);
const start = kept?.choice ?? readOrdersAddress(route.query, isAdmin.value);
/** @type {{count: number, orderId: string, place: {inner: number, top: number}|null, scrollY: number}|null} */
let restoring = kept?.place ?? null;
let addressKey = ordersAddressKey(route.query);
let entryPosition = historyPosition();
let readingAddress = false;
const filter = ref(start.filter);
/** The period, the credit or the pending print a Painel link adds. */
const scope = ref(start.scope);
const query = ref(kept?.query ?? '');
const filterSheet = ref(null);
const filtersButton = ref(null);
const orderSearch = ref(null);
// The sheet edits a draft; "Ver resultados" applies it, Esc discards it.
const draftFilter = ref('');
const searchNotice = ref('');
const items = ref([]);
const counts = ref({ confirmado: 0, pendente: 0 });
const nextCursor = ref(null);
const loading = ref(true);
const loadingMore = ref(false);
const pagedMore = ref(false);
const moreButton = ref(null);
const refreshing = ref(false);
const hasLoaded = ref(false);
const error = ref('');
const pdfError = ref('');
const pdfBusyId = ref('');
const portfolio = ref(kept?.portfolio ?? null);
const portfolioError = ref(false);
const productionFilter = ref(start.production);
const portfolioSeller = ref(start.seller);
const portfolioSellers = ref([]);
const portfolioSellerError = ref(false);
const cutMode = ref(false);
const cutSelection = ref(new Set());
const cutPreview = ref(null);
const cutMembership = ref(null);
const cutTitle = ref(null);
let cutTrigger;
let portfolioController;
const productionBusy = ref('');
const productionError = ref('');
/** @type {import('vue').Ref<{open:(order:any,trigger:EventTarget|null)=>Promise<void>}|null>} */
const deliveryConfirm = ref(null);
const deliveredExpanded = ref(kept?.deliveredExpanded ?? false);
/** @type {import('vue').Ref<{open:(order:any,trigger:EventTarget|null)=>Promise<void>}|null>} */
const receiptPreview = ref(null);
function receiptFocusFallback() {
  return orderSearch.value ?? heading.value;
}
const errorMode = ref('');
// The clock is refreshed on every load, so the inactivity signal does not freeze at the
// value the first render happened to compute.
const now = ref(new Date());
let controller;
let refreshTimer = 0;
let searchTimer = 0;
let clockTimer = 0;

/** The visualization a person chose, whether or not its answer arrived. */
function chosenView() {
  return {
    cut: cutMode.value,
    filter: filter.value,
    production: productionFilter.value,
    query: query.value.trim(),
    scope: scope.value,
  };
}
// PED-10: the rows on the screen belong to the last answer. They are read with
// the choice that brought them until the next answer replaces both.
const shown = ref(chosenView());
/** @param {ReturnType<typeof chosenView>} view */
const isQueue = (view) =>
  view.cut || Boolean(view.production) || view.filter === PRODUCTION_FILTER;
const isProductionQueue = computed(() => isQueue(chosenView()));
const shownQueue = computed(() => isQueue(shown.value));
const updating = computed(() => loading.value && hasLoaded.value);
// Pesquisa UX 2026-10-15, achado 3: exceptions first, then the nearest
// promised delivery; the server's order breaks the ties.
const confirmedOrders = computed(() =>
  queueOrder(
    items.value.filter(
      (order) =>
        order.status === 'confirmado' &&
        (!shownQueue.value || (!order.isTest && !order.deliveredOn)),
    ),
  ),
);
const pendingOrders = computed(() =>
  queueOrder(items.value.filter((order) => order.status === 'pendente')),
);
const confirmedGroups = computed(() => {
  const orders = new Map(PORTFOLIO_GROUPS.map(({ id }) => [id, []]));
  for (const order of confirmedOrders.value) {
    const { days } = due(order);
    const group = order.deliveredOn
      ? 'delivered'
      : days === null
        ? 'no-date'
        : days < 0
          ? 'late'
          : days <= 7
            ? 'week'
            : 'later';
    orders.get(group).push(order);
  }
  orders
    .get('delivered')
    .sort((a, b) => b.deliveredOn.localeCompare(a.deliveredOn));
  return PORTFOLIO_GROUPS.map((group) => ({
    ...group,
    orders: orders.get(group.id),
  })).filter((group) => group.orders.length);
});
const canOpenCutMode = computed(
  () =>
    portfolio.value?.production?.cut > 0 ||
    items.value.some((order) => order.cutMapAvailable === true),
);
const deliveryFilter = computed(
  () =>
    DELIVERY_FILTERS[
      /** @type {keyof typeof DELIVERY_FILTERS} */ (filter.value)
    ] ?? '',
);
const showConfirmed = computed(
  () =>
    shownQueue.value || !['pendente', MINE_FILTER].includes(shown.value.filter),
);
const confirmedTitle = computed(() =>
  shown.value.cut
    ? 'Pedidos para corte'
    : shownQueue.value
      ? 'Prontos para produção'
      : 'Confirmados',
);
const confirmedCount = computed(() => String(counts.value.confirmado));
const showPending = computed(
  () =>
    !shownQueue.value &&
    ['', 'pendente', MINE_FILTER].includes(shown.value.filter),
);
// PLI-10: a filter only the sheet offers is named, with a way out.
/** @param {{filter: string, scope: Record<string, string>}} view */
function commercialScope({
  filter: name,
  scope: { ate, credito, de, impressao },
}) {
  const result = {};
  if (name === 'confirmado' && (de || ate || credito)) {
    result.from = de ?? '';
    result.to = ate ?? '';
    if (credito) result.credit = credito;
  }
  if (name === STORE_FILTER && impressao === 'pendente')
    result.firstPrint = 'pending';
  return result;
}
const commercialFilters = computed(() => commercialScope(chosenView()));
const shownScope = computed(() => commercialScope(shown.value));
const sheetFilterLabel = computed(() => {
  const selected = commercialFilters.value;
  if (selected.firstPrint) return 'Loja · primeira impressão pendente';
  if (selected.from)
    return (
      'Confirmados · ' +
      selected.from.split('-').reverse().join('/') +
      ' a ' +
      selected.to.split('-').reverse().join('/') +
      (selected.credit ? ' · com filtro de crédito' : '')
    );
  return QUICK_VALUES.has(filter.value)
    ? ''
    : (FILTER_LABELS.get(filter.value) ?? '');
});
// PLI-10: the result replaces the old "N confirmados · N pendentes" line; the
// group headings keep both counts (PLI-03). The API counts the search, the
// origin and the owner; the production queue is read here.
const resultTotal = computed(
  () =>
    (showConfirmed.value ? counts.value.confirmado : 0) +
    (showPending.value ? counts.value.pendente : 0),
);
const resultLabel = computed(
  () =>
    `${resultTotal.value} ${resultTotal.value === 1 ? 'pedido' : 'pedidos'}`,
);
const loadedTotal = computed(
  () =>
    (showConfirmed.value ? confirmedOrders.value.length : 0) +
    (showPending.value ? pendingOrders.value.length : 0),
);
const isEmpty = computed(() => loadedTotal.value === 0);
// PED-05: the groups by deadline are made here, from the pages already read.
// While there is another page, their counts and the line by "Ver mais" say so;
// the total is the server's, and it is left out when it does not fit.
const loadedLabel = computed(() => {
  const loaded = loadedTotal.value;
  if (!nextCursor.value)
    return pagedMore.value ? `Todos os ${loaded} pedidos estão carregados` : '';
  return loaded < resultTotal.value
    ? `${loaded} de ${resultTotal.value} pedidos carregados`
    : `${loaded} ${loaded === 1 ? 'pedido carregado' : 'pedidos carregados'}`;
});
/** @param {number} count */
function groupCount(count) {
  if (!nextCursor.value) return String(count);
  return `${count} ${count === 1 ? 'carregado' : 'carregados'}`;
}
const canCreateOrder = computed(() =>
  Boolean(
    selectedContact.value
      ? selectedContact.value.phoneSource !== 'site_unverified' &&
          (selectedContact.value.phone || newContactPhone.value.trim())
      : newContactName.value.trim() && newContactPhone.value.trim(),
  ),
);
const phoneSearchAmbiguous = computed(
  () =>
    contactQuery.value.replace(/\D/gu, '').length >= 10 &&
    contactOptions.value.length > 1,
);

/** @param {Record<string, any>} order */
function customerName(order) {
  return order.ficha?.summary?.cliente || 'Cliente não informado';
}

/** PLI-04: the event and the seller travel with the customer. */
/** @param {Record<string, any>} order */
function customerContext(order) {
  if (isStoreOrder(order)) {
    const product = storeProductLabel(order);
    return product ? `${STORE_ORIGIN_LABEL} · ${product}` : STORE_ORIGIN_LABEL;
  }
  const event = order.ficha?.summary?.nome || 'Sem evento';
  return `${event} · ${order.seller?.name || 'sem vendedor'}`;
}

/** PLI-05: what is missing and for how long, or who confirmed and when. */
/** @param {Record<string, any>} order */
function situation(order) {
  // LOJ-33: a site order reads like any confirmed order, confirmed by the site.
  if (isStoreOrder(order)) return storeConfirmationLabel(order);
  if (order.status === 'confirmado') {
    const who = order.confirmedBy?.name || 'vendedor';
    return `Confirmado por ${who} · ${dateTimeBR(order.confirmedAt)}`;
  }
  const still = elapsedSince(order.updatedAt, now.value);
  const headline = missingHeadline(order.missingFields);
  return still === ''
    ? headline
    : `${headline} · Pedido sem movimentação há ${still}`;
}

/** A confirmed send without a later reply is evidence of waiting. */
function clientWaiting(order) {
  if (order.status !== 'pendente') return '';
  const message = order.lastMessage;
  if (message?.direction !== 'outbound') return '';
  if (!['sent', 'delivered', 'read'].includes(message.deliveryStatus))
    return '';
  if (typeof message.sentAt !== 'string') return '';
  const lastAt = new Date(message.sentAt).getTime();
  if (!Number.isFinite(lastAt) || now.value.getTime() - lastAt < 48 * 3_600_000)
    return '';
  return `Cliente sem resposta há ${elapsedSince(message.sentAt, now.value)}`;
}

function priority(order) {
  if (order.status !== 'pendente') return '';
  if (clientWaiting(order)) return 'Retomar contato';
  const age = now.value.getTime() - new Date(order.updatedAt).getTime();
  return Number.isFinite(age) && age >= 72 * 3_600_000 ? 'Revisar pedido' : '';
}

/** @param {Record<string, any>} order */
function due(order) {
  return deliveryDue(order, now.value);
}

/**
 * What puts an order at the top of its group: a late promised delivery, a
 * pending order to resume or review, a site order nobody printed yet.
 *
 * @param {Record<string, any>} order
 */
function isException(order) {
  return (
    due(order).overdue ||
    Boolean(priority(order)) ||
    (order.status === 'confirmado' && storeFichaPending(order))
  );
}

/** @param {Record<string, any>[]} orders */
function queueOrder(orders) {
  const delivered = (/** @type {Record<string, any>} */ order) =>
    Boolean(order.deliveredOn);
  return orders
    .map((order, index) => ({ days: due(order).days, index, order }))
    .sort((a, b) => {
      const exception =
        Number(isException(b.order)) - Number(isException(a.order));
      if (exception !== 0) return exception;
      const done = Number(delivered(a.order)) - Number(delivered(b.order));
      if (done !== 0) return done;
      if (a.days !== b.days) {
        if (a.days === null) return 1;
        if (b.days === null) return -1;
        return a.days - b.days;
      }
      return a.index - b.index;
    })
    .map(({ order }) => order);
}

function openOrder(order, event) {
  if (
    event.target?.closest?.(
      'a, button, input, label, select, textarea, summary',
    )
  )
    return;
  void router.push(`/pedidos/${order.id}`);
}

/** @param {Event} event */
function openNewOrder(event) {
  const dialog = newOrderDialog.value;
  if (!(dialog instanceof HTMLDialogElement)) return;
  contactController?.abort();
  if (contactSearchTimer) globalThis.clearTimeout(contactSearchTimer);
  cancelNewPhoneSearch();
  contactQuery.value = '';
  contactOptions.value = [];
  newPhoneMatches.value = [];
  newPhoneChecked.value = false;
  selectedContact.value = null;
  newContactName.value = '';
  newContactPhone.value = '';
  newContactEmail.value = '';
  createError.value = '';
  contactCreateKey = '';
  detailsUpdateKey = '';
  orderCreateKey = '';
  openDialog(dialog, /** @type {HTMLElement} */ (event.currentTarget));
}

async function searchContacts() {
  contactController?.abort();
  const needle = contactQuery.value.trim();
  if (needle.length < 2 || selectedContact.value) {
    contactOptions.value = [];
    contactSearching.value = false;
    return;
  }
  const currentController = new AbortController();
  contactController = currentController;
  contactSearching.value = true;
  try {
    const response = await request('/api/v1/contacts/search', {
      body: { limit: 10, q: needle },
      method: 'POST',
      signal: currentController.signal,
    });
    contactOptions.value = response.data.items;
    createError.value = '';
  } catch (cause) {
    if (cause?.name !== 'AbortError') {
      createError.value = 'Não foi possível buscar clientes.';
    }
  } finally {
    if (contactController === currentController) contactSearching.value = false;
  }
}

/** @param {Record<string, any>} contact */
function selectContact(contact) {
  contactController?.abort();
  if (contactSearchTimer) globalThis.clearTimeout(contactSearchTimer);
  cancelNewPhoneSearch();
  selectedContact.value = contact;
  contactQuery.value = contact.label;
  contactOptions.value = [];
  newPhoneMatches.value = [];
  newPhoneChecked.value = false;
  createError.value = '';
  orderCreateKey = '';
  detailsUpdateKey = '';
  if (contact.phoneSource === 'site_unverified') {
    void nextTick(() => unverifiedPhoneNotice.value?.focus());
  }
}

async function changeSelectedContact() {
  selectedContact.value = null;
  contactQuery.value = '';
  newPhoneMatches.value = [];
  newPhoneChecked.value = false;
  newContactPhone.value = '';
  newContactEmail.value = '';
  detailsUpdateKey = '';
  await nextTick();
  contactSearchInput.value?.focus();
}

async function completeLegacyContact(contact, phone) {
  detailsUpdateKey ||= commandKey();
  try {
    const response = await request(
      `/api/v1/contacts/${encodeURIComponent(contact.id)}/details`,
      {
        body: {
          expectedVersion: contact.version,
          phone,
          ...(newContactEmail.value.trim()
            ? { email: newContactEmail.value.trim() }
            : {}),
        },
        idempotencyKey: detailsUpdateKey,
        method: 'POST',
      },
    );
    selectedContact.value = {
      ...contact,
      ...response.data.contact,
      label: response.data.contact.label || contact.label,
    };
    detailsUpdateKey = '';
    return selectedContact.value;
  } catch (cause) {
    createError.value =
      Number(cause?.status) === 409
        ? 'O cliente foi alterado ou esse telefone já está em outro cadastro. Busque pelo telefone e revise antes de continuar.'
        : Number(cause?.status) === 400
          ? INVALID_MANUAL_PHONE
          : 'Não foi possível salvar o telefone. Tente novamente.';
    await nextTick();
    createErrorAlert.value?.focus();
    return null;
  }
}

/** @param {string} phone */
async function createContact(phone) {
  const displayName = newContactName.value.trim();
  const email = newContactEmail.value.trim();
  if (newPhoneMatches.value.length) {
    createError.value =
      'Esse telefone aparece em outros cadastros. Escolha um cliente da lista antes de criar o pedido.';
    await nextTick();
    createErrorAlert.value?.focus();
    return null;
  }
  // The create command checks phone matches in the same transaction as the insert.
  cancelNewPhoneSearch();
  contactCreateKey ||= commandKey();
  try {
    const response = await request('/api/v1/contacts', {
      body: { displayName, phone, ...(email ? { email } : {}) },
      idempotencyKey: contactCreateKey,
      method: 'POST',
    });
    selectContact(response.data.contact);
    newContactName.value = '';
    newContactPhone.value = '';
    newContactEmail.value = '';
    contactCreateKey = '';
    return response.data.contact;
  } catch (cause) {
    if (cause?.code === 'CONTACT_PHONE_MATCH') void searchNewPhone();
    createError.value =
      Number(cause?.status) === 400
        ? 'Confira o telefone e o e-mail informados.'
        : Number(cause?.status) === 409
          ? 'Já existe um cliente com esse telefone ou o cadastro mudou. Busque pelo telefone e selecione o cadastro existente.'
          : 'Não foi possível cadastrar o cliente. Tente novamente.';
    await nextTick();
    createErrorAlert.value?.focus();
    return null;
  }
}

function cancelNewPhoneSearch() {
  globalThis.clearTimeout(newPhoneSearchTimer);
  newPhoneSearchTimer = 0;
  newPhoneController?.abort();
  newPhoneController = undefined;
  newPhoneSearching.value = false;
}

async function searchNewPhone() {
  const phone = normalizedNewPhone.value;
  if (!phone || selectedContact.value || !newOrderDialog.value?.open) return;
  cancelNewPhoneSearch();
  newPhoneChecked.value = false;
  const currentController = new AbortController();
  newPhoneController = currentController;
  newPhoneSearching.value = true;
  try {
    const response = await request('/api/v1/contacts/search', {
      body: { limit: 10, q: phone },
      method: 'POST',
      signal: currentController.signal,
    });
    if (newPhoneController !== currentController) return;
    newPhoneMatches.value = response.data.items;
    newPhoneChecked.value = true;
  } catch {
    // Leave the preview unset. Submission can still use the create command.
  } finally {
    if (newPhoneController === currentController)
      newPhoneSearching.value = false;
  }
}

async function createOrder() {
  if (!canCreateOrder.value || orderCreating.value) return;
  const phone = normalizedNewPhone.value;
  if (!selectedContact.value?.phone && !phone) {
    createError.value = INVALID_MANUAL_PHONE;
    await nextTick();
    manualPhoneInput.value?.focus();
    return;
  }
  orderCreating.value = true;
  createError.value = '';
  try {
    let contact = selectedContact.value;
    if (!contact && phone) contact = await createContact(phone);
    if (!contact) return;
    if (!contact.phone && phone) {
      contact = await completeLegacyContact(contact, phone);
      if (!contact) return;
    }
    orderCreateKey ||= commandKey();
    const response = await request('/api/v1/orders', {
      body: { contactId: contact.id },
      idempotencyKey: orderCreateKey,
      method: 'POST',
    });
    newOrderDialog.value?.close();
    orderCreateKey = '';
    await router.push(`/pedidos/${response.data.order.id}`);
  } catch (cause) {
    createError.value =
      cause?.code === 'CONTACT_PHONE_REQUIRED'
        ? 'O telefone deste contato foi apenas informado no chat. Abra a conversa na Caixa de Entrada para criar o pedido deste atendimento.'
        : Number(cause?.status) === 403
          ? 'Você não tem permissão para criar pedidos.'
          : 'Não foi possível criar o pedido. Tente novamente.';
    await nextTick();
    createErrorAlert.value?.focus();
  } finally {
    orderCreating.value = false;
  }
}

watch(contactQuery, () => {
  if (selectedContact.value?.label !== contactQuery.value) {
    selectedContact.value = null;
    orderCreateKey = '';
  }
  if (contactSearchTimer) globalThis.clearTimeout(contactSearchTimer);
  contactSearchTimer = globalThis.setTimeout(() => {
    contactSearchTimer = 0;
    void searchContacts();
  }, 250);
});
watch(newContactName, () => {
  contactCreateKey = '';
});
watch([normalizedNewPhone, newContactEmail], () => {
  contactCreateKey = '';
  detailsUpdateKey = '';
});
watch(newContactPhone, () => {
  createError.value = '';
});
watch(normalizedNewPhone, (phone) => {
  cancelNewPhoneSearch();
  newPhoneChecked.value = false;
  newPhoneMatches.value = [];
  if (!phone || selectedContact.value) return;
  newPhoneSearchTimer = globalThis.setTimeout(() => {
    newPhoneSearchTimer = 0;
    void searchNewPhone();
  }, SEARCH_DELAY_MS);
});

/** @param {string|null} cursor */
function listRequest(cursor) {
  if (!isProductionQueue.value && deliveryFilter.value) {
    return {
      url: `/api/v1/orders?delivery=${deliveryFilter.value}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
      options: {},
    };
  }
  const needle = query.value.trim();
  const base = isProductionQueue.value
    ? { production: cutMode.value ? 'cut' : productionFilter.value || 'all' }
    : filter.value === STORE_FILTER
      ? { origin: STORE_FILTER, ...commercialFilters.value }
      : filter.value === MINE_FILTER
        ? { owner: 'me', status: 'pendente' }
        : {
            ...(filter.value ? { status: filter.value } : {}),
            ...commercialFilters.value,
          };
  if (!base.owner && !base.origin && !commercialFilters.value.from) {
    if (isAdmin.value && portfolioSeller.value)
      base.seller = portfolioSeller.value;
    else if (!isAdmin.value && sessionUser.value?.id) base.owner = 'me';
  }
  const fields = {
    ...base,
    ...(needle ? { q: needle } : {}),
    ...(cursor ? { cursor } : {}),
  };
  if ((needle.match(/\d/gu) ?? []).length >= 8) {
    return {
      url: '/api/v1/orders/search',
      options: {
        method: 'POST',
        body: { ...fields, limit: PAGE_SIZE },
      },
    };
  }
  const params = new globalThis.URLSearchParams({
    ...fields,
    limit: String(PAGE_SIZE),
  });
  return { url: `/api/v1/orders?${params}`, options: {} };
}

async function loadPortfolio() {
  portfolioController?.abort();
  const current = new AbortController();
  portfolioController = current;
  const search = portfolioSeller.value
    ? `?${new URLSearchParams({ seller: portfolioSeller.value })}`
    : '';
  portfolioError.value = false;
  try {
    const { data } = await request(`/api/v1/orders/portfolio${search}`, {
      signal: current.signal,
    });
    if (!current.signal.aborted) portfolio.value = data;
  } catch {
    if (!current.signal.aborted) {
      portfolio.value = null;
      portfolioError.value = true;
    }
  }
}

async function loadPortfolioSellers() {
  if (!isAdmin.value) return;
  try {
    const { data } = await request('/api/v1/users/assignable');
    portfolioSellers.value = data.users ?? [];
    portfolioSellerError.value = false;
    // A name that is no longer on the team cannot hold the list in silence.
    if (
      portfolioSeller.value &&
      !portfolioSellers.value.some(({ id }) => id === portfolioSeller.value)
    )
      portfolioSeller.value = '';
  } catch {
    portfolioSellerError.value = true;
  }
}

/** PED-02: the address follows the filters. The search never goes there. */
function syncAddress() {
  const next = ordersAddress(
    {
      filter: filter.value,
      production: productionFilter.value,
      scope: scope.value,
      seller: isAdmin.value ? portfolioSeller.value : '',
    },
    route.query,
  );
  const key = ordersAddressKey(next);
  if (key === addressKey) return;
  addressKey = key;
  void router.replace({ path: ORDERS_PATH, query: next });
}

/** A person chose another visualization: it wins over a pending return. */
function showChoice() {
  restoring = null;
  syncAddress();
  void load();
}

/**
 * A link to the list followed from the list itself (the menu, a Painel
 * destination, Back between two lists) opens it as a new visit.
 */
async function openFromAddress() {
  const next = readOrdersAddress(route.query, isAdmin.value);
  const sellerChanged = next.seller !== portfolioSeller.value;
  addressKey = ordersAddressKey(route.query);
  entryPosition = historyPosition();
  restoring = null;
  readingAddress = true;
  filter.value = next.filter;
  scope.value = next.scope;
  productionFilter.value = next.production;
  portfolioSeller.value = next.seller;
  query.value = '';
  searchNotice.value = '';
  cutMode.value = false;
  cutSelection.value = new Set();
  await nextTick();
  readingAddress = false;
  deliveredExpanded.value = false;
  heading.value?.focus();
  void load();
  if (sellerChanged) void loadPortfolio();
}

/** @param {string} orderId */
function orderRow(orderId) {
  return document.querySelector(`[data-order-row="${CSS.escape(orderId)}"]`);
}

/** The rows a person can reach, in reading order. @returns {Element[]} */
function reachableRows() {
  return [...document.querySelectorAll('[data-order-row]')].filter(
    (row) => row.getClientRects().length,
  );
}

/** @param {Element|null|undefined} row @param {string} [selector] */
function focusRow(row, selector = '.order-number-link') {
  const target = /** @type {HTMLElement|null|undefined} */ (
    row?.querySelector(selector) ?? row?.querySelector('.order-number-link')
  );
  if (!target) return false;
  target.focus({ preventScroll: true });
  if (!rowInView(target)) target.scrollIntoView({ block: 'center' });
  return true;
}

/** Only who is still at the page title, or nowhere, is taken to the row. */
async function restorePlace(target) {
  await nextTick();
  const active = document.activeElement;
  if (active !== document.body && active !== heading.value) return;
  const row = orderRow(target.orderId);
  const shownRow = row?.getClientRects().length ? row : null;
  if (shownRow && target.place) holdRow(shownRow, target.place);
  else globalThis.scrollTo({ behavior: 'instant', top: target.scrollY });
  focusRow(shownRow);
}

function selectProductionFilter(value) {
  filter.value = '';
  scope.value = {};
  productionFilter.value = value;
  showChoice();
}

async function toggleCutMode(event) {
  if (cutMode.value) {
    cancelCutMode();
    return;
  }
  cutTrigger = event.currentTarget;
  cutMode.value = true;
  cutSelection.value = new Set();
  restoring = null;
  void load();
  await nextTick();
  cutTitle.value?.focus();
}

function cancelCutMode() {
  cutMode.value = false;
  cutSelection.value = new Set();
  void load();
  nextTick(() => cutTrigger?.focus());
}

function selectForCut(order, event) {
  if (event.currentTarget.checked) cutSelection.value.add(order.id);
  else cutSelection.value.delete(order.id);
}

function openCutPreview(event) {
  cutPreview.value?.open([...cutSelection.value], event.currentTarget);
}

function removeMappedOrders(ids) {
  const mapped = new Set(ids);
  for (const id of mapped) cutSelection.value.delete(id);
  items.value = items.value.map((order) =>
    mapped.has(order.id) ? { ...order, cutMapAvailable: false } : order,
  );
  void load(true);
}

function restoreCutSelectionFocus() {
  if (cutMode.value && !cutSelection.value.size)
    nextTick(() => cutTitle.value?.focus());
}

function stageFor(order) {
  return order.productionStage ? PRODUCTION_STEPS[order.productionStage] : null;
}

/** The orders around one, the next ones first: where the reading goes on. */
function neighbours(orderId) {
  const ids = reachableRows().map((row) => row.getAttribute('data-order-row'));
  const index = ids.indexOf(orderId);
  if (index < 0) return [];
  return [...ids.slice(index + 1), ...ids.slice(0, index).reverse()];
}

/** The actions of the first of these orders still on the list. */
function focusFirstOf(orderIds) {
  for (const id of orderIds) {
    const row = orderRow(id);
    if (
      row?.getClientRects().length &&
      focusRow(row, '.order-row-menu-trigger')
    )
      return;
  }
  /** @type {HTMLElement|null} */ (
    document.querySelector('[aria-controls="portfolio-group-delivered"]') ??
      heading.value
  )?.focus();
}

function sendStage(order, path, key, body = {}) {
  return request(`/api/v1/orders/${encodeURIComponent(order.id)}/${path}`, {
    method: 'POST',
    idempotencyKey: key,
    body: { expectedVersion: order.version, ...body },
  });
}

function showUpdated(order, updated) {
  items.value = items.value.map((current) =>
    current.id === order.id ? { ...current, ...updated } : current,
  );
  void loadPortfolio();
}

/** PED-03: only the delivery asks first; the other stages go straight. */
async function changeStage(order, stage, trigger = null) {
  if (!stage || productionBusy.value || order.productionEditable !== true)
    return;
  productionError.value = '';
  if (stage === 'delivered') {
    void deliveryConfirm.value?.open(order, trigger);
    return;
  }
  productionBusy.value = order.id;
  const around = neighbours(order.id);
  try {
    const { data } = await sendStage(order, 'production-stage', commandKey(), {
      stage,
    });
    showUpdated(order, data.order);
    notify(`Etapa do pedido ${order.number} atualizada.`);
    await load(true);
    productionBusy.value = '';
    await nextTick();
    if (document.activeElement === document.body)
      focusFirstOf([order.id, ...around]);
  } catch (cause) {
    productionError.value =
      cause?.status === 409
        ? 'O pedido mudou. Confira a etapa atual antes de tentar novamente.'
        : 'Não foi possível atualizar a etapa do pedido.';
    if ([403, 404, 409].includes(cause?.status)) void load(true);
  } finally {
    productionBusy.value = '';
  }
}

let aroundDelivered = [];
/** What the confirmation asks for; it reports the failure where it is. */
async function deliver(order, key) {
  productionBusy.value = order.id;
  try {
    const { data } = await sendStage(order, 'delivery-confirmation', key);
    aroundDelivered = neighbours(order.id);
    showUpdated(order, data.order);
    return { ok: true };
  } catch (cause) {
    const status = Number(cause?.status);
    if (![403, 404, 409].includes(status))
      return {
        ok: false,
        message:
          'Não foi possível confirmar a entrega. Tente novamente: ela não será registrada duas vezes.',
      };
    void load(true);
    return {
      blocked: true,
      message:
        status === 403
          ? 'Você não pode confirmar a entrega deste pedido.'
          : 'O pedido mudou e a entrega não foi confirmada. Feche, confira a etapa atual na lista e tente novamente.',
      ok: false,
    };
  } finally {
    productionBusy.value = '';
  }
}

async function afterDeliveryConfirm({ delivered, failed, order, trigger }) {
  await nextTick();
  if (!delivered) {
    if (trigger?.isConnected && trigger.getClientRects().length)
      trigger.focus();
    else focusFirstOf([order.id]);
    // An answer that never came may have recorded the delivery.
    if (failed) void load(true);
    return;
  }
  const around = aroundDelivered;
  focusFirstOf(around);
  notify(
    shownQueue.value || deliveryFilter.value
      ? `Pedido ${order.number} marcado como entregue. Ele saiu desta lista.`
      : `Pedido ${order.number} marcado como entregue. Ele está em Entregues, no fim da lista.`,
  );
  await load(true);
  await nextTick();
  if (document.activeElement === document.body) focusFirstOf(around);
}

/**
 * PED-10: a new choice keeps the previous rows, out of reach and said to be
 * updating, until its answer arrives. A failure takes them away, so they are
 * never read as the answer to the new choice.
 *
 * @param {boolean} [silent] the same choice, read again.
 */
async function load(silent = false) {
  // A live event may come while a new choice is still on its way.
  const replacing = !silent || loading.value;
  controller?.abort();
  const currentController = new AbortController();
  controller = currentController;
  if (replacing) {
    loading.value = true;
    error.value = '';
  } else refreshing.value = true;
  const view = chosenView();
  const desiredLength = Math.max(
    replacing ? 0 : items.value.length,
    restoring?.count ?? 0,
  );
  try {
    const listing = listRequest(null);
    const response = await request(listing.url, {
      ...listing.options,
      signal: currentController.signal,
    });
    const retrieved = response.data.items;
    let lastPage = response.data;
    while (retrieved.length < desiredLength && lastPage.nextCursor) {
      const subsequent = listRequest(lastPage.nextCursor);
      const result = await request(subsequent.url, {
        ...subsequent.options,
        signal: currentController.signal,
      });
      lastPage = result.data;
      retrieved.push(...lastPage.items);
    }
    if (currentController.signal.aborted) return;
    items.value = retrieved;
    counts.value = lastPage.counts;
    nextCursor.value = lastPage.nextCursor;
    shown.value = view;
    pagedMore.value = retrieved.length > PAGE_SIZE;
    hasLoaded.value = true;
    now.value = new Date();
    error.value = '';
    errorMode.value = '';
  } catch (cause) {
    if (cause?.name !== 'AbortError') {
      if (replacing) {
        items.value = [];
        nextCursor.value = null;
        hasLoaded.value = false;
      }
      error.value = hasLoaded.value
        ? 'Não foi possível atualizar os pedidos. Os dados exibidos podem estar desatualizados.'
        : 'Não foi possível carregar os pedidos.';
      errorMode.value = 'list';
    }
  } finally {
    if (controller === currentController) {
      loading.value = false;
      refreshing.value = false;
      if (restoring && hasLoaded.value) {
        const target = restoring;
        restoring = null;
        void restorePlace(target);
      }
    }
  }
}

/**
 * PED-05: a new page falls into the groups by deadline, so part of it comes in
 * above the reader. The last row in sight stays where it was, and the focus
 * goes to the order that now follows it, or stays on that row.
 *
 * @param {Element|undefined} anchor
 * @param {{inner: number, top: number}|undefined} place
 * @param {Set<string>} known the orders that were already on the list.
 */
async function keepReading(anchor, place, known) {
  await nextTick();
  if (anchor?.isConnected && place) holdRow(anchor, place);
  const active = document.activeElement;
  if (active !== document.body && active !== moreButton.value) return;
  const rows = reachableRows();
  const next = anchor
    ? rows[rows.indexOf(anchor) + 1]
    : rows.find((row) => !known.has(row.getAttribute('data-order-row')));
  const isNew = next && !known.has(next.getAttribute('data-order-row'));
  focusRow(isNew ? next : anchor);
}

/** PLI-07: "Ver mais" appends the next page instead of replacing the list. */
async function loadMore() {
  if (
    !nextCursor.value ||
    loadingMore.value ||
    refreshing.value ||
    loading.value
  )
    return;
  const current = controller;
  loadingMore.value = true;
  try {
    const listing = listRequest(nextCursor.value);
    const response = await request(listing.url, {
      ...listing.options,
      signal: current?.signal,
    });
    if (current !== controller || current?.signal.aborted) return;
    const known = new Set(items.value.map(({ id }) => id));
    const anchor = reachableRows().filter(rowInView).at(-1);
    const place = anchor && rowPlace(anchor);
    items.value = [...items.value, ...response.data.items];
    counts.value = response.data.counts;
    nextCursor.value = response.data.nextCursor;
    pagedMore.value = true;
    now.value = new Date();
    error.value = '';
    errorMode.value = '';
    void keepReading(anchor, place, known);
  } catch {
    if (current !== controller || current?.signal.aborted) return;
    error.value = 'Não foi possível carregar mais pedidos.';
    errorMode.value = 'more';
  } finally {
    loadingMore.value = false;
  }
}

async function retryInitialLoad() {
  await load();
  await nextTick();
  heading.value?.focus();
}

/** PIM-13: the same approved ficha, delivered as a PDF file. */
/** @param {Record<string, any>} order */
async function generatePdf(order) {
  if (pdfBusyId.value) return;
  pdfBusyId.value = order.id;
  pdfError.value = '';
  try {
    downloadPdf(pdfFile(await getOrderPdf(order.id), order.number));
    if (storeFichaPending(order)) void load(true);
  } catch (cause) {
    pdfError.value =
      cause?.code === 'PRINT_FINANCIAL_TEXT_REVIEW_REQUIRED'
        ? 'Revise as informações financeiras nos textos do pedido antes de gerar a ficha da fábrica.'
        : Number(cause?.status) === 409
          ? 'Este pedido foi reaberto. Atualize a lista antes de gerar o PDF.'
          : 'Não foi possível gerar o PDF. Tente novamente.';
  } finally {
    pdfBusyId.value = '';
  }
}

/** @param {string} value */
function selectFilter(value) {
  if (filter.value === value && !productionFilter.value) return;
  productionFilter.value = '';
  searchNotice.value = '';
  filter.value = value;
  scope.value = {};
  showChoice();
}

/** PLI-09: the sheet opens on the filter in use. @param {Event} event */
function openFilters(event) {
  draftFilter.value = filter.value;
  /** @type {any} */ (filterSheet.value)?.open(
    /** @type {HTMLElement} */ (event.currentTarget),
  );
}

function applySheetFilter() {
  selectFilter(draftFilter.value);
}

async function clearSearch() {
  query.value = '';
  await nextTick();
  orderSearch.value?.focus();
}

/**
 * PLI-10: back to every order. The filter leaves the address too and the
 * search stays; the focus lands on "Filtros", where another one is chosen.
 */
async function clearFilter() {
  selectFilter('');
  await nextTick();
  /** @type {HTMLElement|null} */ (filtersButton.value)?.focus();
}

/** Collapses bursts of live events into one silent refresh. */
function scheduleLiveRefresh() {
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  refreshTimer = globalThis.setTimeout(() => {
    refreshTimer = 0;
    void load(true);
    void loadPortfolio();
  }, LIVE_REFRESH_DELAY_MS);
}

watch(query, () => {
  if (readingAddress) return;
  restoring = null;
  deliveredExpanded.value = Boolean(query.value.trim());
  // A delivery view is a short list in promised order; a search reads every
  // order again.
  if (!isProductionQueue.value && deliveryFilter.value && query.value.trim()) {
    filter.value = '';
    syncAddress();
    searchNotice.value =
      'A busca está em todos os pedidos. A visualização por entrega foi removida.';
  }
  if (!query.value.trim()) searchNotice.value = '';
  if (searchTimer) globalThis.clearTimeout(searchTimer);
  searchTimer = globalThis.setTimeout(() => {
    searchTimer = 0;
    void load();
  }, SEARCH_DELAY_MS);
});

watch(portfolioSeller, () => {
  if (readingAddress) return;
  cutSelection.value = new Set();
  portfolio.value = null;
  showChoice();
  void loadPortfolio();
});

// The list stays alive between its own addresses (router.js, `viewKey`): the
// ones this page writes are already known; any other came from a link.
watch(
  () => [route.path, ordersAddressKey(route.query)],
  ([path, key]) => {
    if (path === ORDERS_PATH && key !== addressKey) void openFromAddress();
  },
);

// PLI-08: order, conversation and contact changes may change the list's labels
// or the last message used to prioritize contact.
watch(liveEvent, (event) => {
  if (
    event?.reset ||
    [
      'inbox.order.changed',
      'inbox.conversation.changed',
      'inbox.contact.changed',
    ].includes(event?.type)
  ) {
    scheduleLiveRefresh();
  }
});

// PED-02: what the list keeps while one of its orders is open.
onBeforeRouteLeave((to) => {
  const { orderId } = to.params;
  if (typeof orderId !== 'string' || !orderId) return;
  // Another tab may have signed in as someone else: this list is not theirs.
  if (!visitor || sessionUser.value?.id !== visitor) return;
  if (!to.path.startsWith(`${ORDERS_PATH}/`)) return;
  const row = orderRow(orderId);
  rememberOrdersVisit(router, {
    orderId,
    position: entryPosition,
    state: {
      choice: {
        filter: filter.value,
        production: productionFilter.value,
        scope: scope.value,
        seller: portfolioSeller.value,
      },
      deliveredExpanded: deliveredExpanded.value,
      place: {
        count: Math.min(items.value.length, RESTORE_LIMIT),
        orderId,
        place: row && rowInView(row) ? rowPlace(row) : null,
        scrollY: globalThis.scrollY,
      },
      portfolio: portfolio.value,
      query: query.value,
    },
    userId: visitor,
  });
});

onMounted(() => {
  heading.value?.focus();
  // The order page's link to the list has no filter; the list puts it back.
  syncAddress();
  void load();
  void loadPortfolio();
  void loadPortfolioSellers();
  clockTimer = globalThis.setInterval(() => {
    now.value = new Date();
  }, 60_000);
});
onBeforeUnmount(() => {
  controller?.abort();
  portfolioController?.abort();
  contactController?.abort();
  cancelNewPhoneSearch();
  if (contactSearchTimer) globalThis.clearTimeout(contactSearchTimer);
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  if (searchTimer) globalThis.clearTimeout(searchTimer);
  if (clockTimer) globalThis.clearInterval(clockTimer);
});
</script>

<template>
  <div class="page orders-portfolio" :data-cut-mode="cutMode || undefined">
    <!-- RFC 024: one line, so the first order shows on a phone. -->
    <header class="page-heading orders-heading">
      <h1 ref="heading" tabindex="-1">
        {{ isAdmin ? 'Pedidos' : 'Meus pedidos' }}
      </h1>
      <button type="button" class="primary" @click="openNewOrder">
        Novo pedido
      </button>
    </header>

    <dialog
      ref="newOrderDialog"
      class="op-dialog manual-order-dialog"
      aria-labelledby="new-order-title"
      @close="cancelNewPhoneSearch"
      @cancel="orderCreating && $event.preventDefault()"
    >
      <h2 id="new-order-title">Novo pedido</h2>
      <p>
        Encontre o cliente pelo telefone ou nome, ou informe os dados abaixo
        para criar o pedido.
      </p>
      <div class="manual-order-field">
        <label for="new-order-contact"
          >Buscar cliente por telefone ou nome</label
        >
        <input
          id="new-order-contact"
          ref="contactSearchInput"
          v-model="contactQuery"
          type="search"
          autocomplete="off"
          :disabled="orderCreating"
          aria-describedby="new-order-search-help"
        />
        <p id="new-order-search-help" class="op-hint">
          Informe o telefone completo ou ao menos duas letras do nome. Confira o
          telefone antes de selecionar um cliente com nome repetido.
        </p>
      </div>
      <p v-if="contactSearching" role="status">Buscando clientes…</p>
      <p v-if="phoneSearchAmbiguous" role="alert" class="op-alert">
        Há mais de um cadastro para esse telefone. Confira a ficha e o histórico
        de cada cliente antes de escolher.
      </p>
      <ul
        v-if="contactOptions.length"
        class="manual-contact-options"
        aria-label="Resultados da busca de clientes"
      >
        <li v-for="contact in contactOptions" :key="contact.id">
          <button
            type="button"
            :disabled="orderCreating"
            @click="selectContact(contact)"
          >
            Selecionar {{ contact.label }}
            <small v-if="contact.phone">
              {{ formatPhoneNumber(contact.phone) }} ·
              {{
                contact.phoneSource === 'site_unverified'
                  ? 'informado no site · não confirmado'
                  : 'telefone'
              }}
            </small>
            <small v-if="!contact.identities?.length"
              >Cadastro sem canal vinculado</small
            >
            <small
              v-if="
                contact.identities?.length &&
                contact.identities[0].channel !== 'site_chat'
              "
            >
              {{ contact.identities[0].channel }} · final
              {{ contact.identities[0].externalId?.slice(-4) }}
            </small>
          </button>
          <RouterLink
            :to="`/clientes/${contact.id}`"
            target="_blank"
            rel="noopener noreferrer"
          >
            Conferir ficha de {{ contact.label }} em outra aba
          </RouterLink>
        </li>
      </ul>
      <p
        v-else-if="
          contactQuery.trim().length >= 2 &&
          !contactSearching &&
          !selectedContact
        "
        role="status"
      >
        Nenhum cliente encontrado nesta busca.
      </p>
      <p v-if="selectedContact" role="status">
        Cliente selecionado: <strong>{{ selectedContact.label }}</strong>
        <button
          type="button"
          class="link-button"
          :disabled="orderCreating"
          @click="changeSelectedContact"
        >
          Trocar cliente
        </button>
      </p>
      <p
        v-if="selectedContact?.phoneSource === 'site_unverified'"
        ref="unverifiedPhoneNotice"
        class="op-alert"
        role="status"
        tabindex="-1"
      >
        Este telefone foi informado no chat e ainda não foi confirmado. Abra a
        conversa pela
        <RouterLink :to="`/clientes/${selectedContact.id}`">
          ficha do contato</RouterLink
        >
        para criar o pedido deste atendimento.
      </p>
      <fieldset
        v-if="selectedContact && !selectedContact.phone"
        class="manual-contact-create"
        :disabled="orderCreating"
      >
        <legend>Completar telefone deste cliente</legend>
        <p id="legacy-phone-help" class="op-hint">
          Informe o telefone com DDD para completar o cadastro e criar o pedido.
        </p>
        <label for="legacy-contact-phone">Telefone</label>
        <input
          id="legacy-contact-phone"
          ref="manualPhoneInput"
          v-model="newContactPhone"
          type="tel"
          inputmode="tel"
          autocomplete="tel"
          aria-describedby="legacy-phone-help"
          :aria-invalid="createError === INVALID_MANUAL_PHONE || undefined"
          required
        />
        <label for="legacy-contact-email"
          >E-mail <span class="op-hint">(opcional)</span></label
        >
        <input
          id="legacy-contact-email"
          v-model="newContactEmail"
          type="email"
          autocomplete="email"
          maxlength="254"
        />
      </fieldset>
      <fieldset
        v-if="!selectedContact"
        class="manual-contact-create"
        :disabled="orderCreating"
      >
        <legend>Cliente novo</legend>
        <p id="new-contact-phone-help" class="op-hint">
          Informe o telefone com DDD. O +55 e o hífen são opcionais.
        </p>
        <label for="new-contact-name">Nome</label>
        <input
          id="new-contact-name"
          v-model="newContactName"
          type="text"
          maxlength="120"
          autocomplete="name"
          required
        />
        <label for="new-contact-phone">Telefone</label>
        <input
          id="new-contact-phone"
          ref="manualPhoneInput"
          v-model="newContactPhone"
          type="tel"
          inputmode="tel"
          autocomplete="tel"
          aria-describedby="new-contact-phone-help"
          :aria-invalid="createError === INVALID_MANUAL_PHONE || undefined"
          placeholder="(11) 99999-9999"
          required
        />
        <p v-if="newPhoneSearching" role="status">
          Conferindo cadastros com esse telefone…
        </p>
        <p v-else-if="newPhoneChecked" role="status" aria-live="polite">
          {{
            newPhoneMatches.length
              ? `${newPhoneMatches.length} cadastro${newPhoneMatches.length === 1 ? '' : 's'} encontrado${newPhoneMatches.length === 1 ? '' : 's'} para esse telefone. Escolha um cliente da lista antes de criar o pedido.`
              : 'Nenhum cadastro encontrado com esse telefone.'
          }}
        </p>
        <div
          v-if="newPhoneMatches.length"
          class="op-alert"
          role="group"
          aria-label="Cadastros com o telefone informado"
        >
          <p>
            Esse telefone já aparece no CRM. Confira e escolha o cadastro antes
            de criar o pedido.
          </p>
          <ul class="manual-contact-options">
            <li v-for="contact in newPhoneMatches" :key="contact.id">
              <button type="button" @click="selectContact(contact)">
                Selecionar {{ contact.label }} ·
                {{ formatPhoneNumber(contact.phone) }}
                <span v-if="contact.phoneSource === 'site_unverified'">
                  · informado no site · não confirmado
                </span>
              </button>
              <RouterLink
                :to="`/clientes/${contact.id}`"
                target="_blank"
                rel="noopener noreferrer"
              >
                Conferir ficha de {{ contact.label }} em outra aba
              </RouterLink>
            </li>
          </ul>
        </div>
        <label for="new-contact-email"
          >E-mail <span class="op-hint">(opcional)</span></label
        >
        <input
          id="new-contact-email"
          v-model="newContactEmail"
          type="email"
          autocomplete="email"
          maxlength="254"
        />
      </fieldset>
      <p
        v-if="createError"
        ref="createErrorAlert"
        tabindex="-1"
        role="alert"
        class="op-alert"
      >
        {{ createError }}
      </p>
      <div class="op-dialog-actions">
        <button
          type="button"
          :disabled="orderCreating"
          @click="newOrderDialog?.close()"
        >
          Cancelar
        </button>
        <button
          type="button"
          class="primary"
          :disabled="!canCreateOrder || orderCreating"
          @click="createOrder"
        >
          Criar pedido
        </button>
      </div>
    </dialog>

    <OrderPortfolioOverview
      :overview="portfolio"
      :error="portfolioError"
      :active="productionFilter"
      :cutting="cutMode"
      :cut-enabled="canOpenCutMode"
      @filter="selectProductionFilter"
      @cut="toggleCutMode"
      @retry="loadPortfolio"
    />

    <div class="filter-bar orders-filter-bar">
      <div class="search-control orders-search" role="search">
        <label for="order-search" class="sr-only"
          >Buscar número, cliente ou telefone</label
        >
        <div class="search-field">
          <AppIcon class="orders-search-icon" name="search" />
          <input
            id="order-search"
            ref="orderSearch"
            v-model="query"
            type="search"
            placeholder="Nº, cliente ou telefone"
          />
          <button
            v-if="query"
            type="button"
            class="quiet icon-button portfolio-clear-search"
            aria-label="Limpar campo de busca"
            @click="clearSearch"
          >
            <AppIcon name="close" />
          </button>
        </div>
      </div>
      <div
        v-if="!cutMode"
        class="chip-row orders-chip-row"
        role="group"
        aria-label="Filtrar pedidos"
      >
        <button
          v-for="option in QUICK_FILTERS"
          :key="option.value"
          class="chip"
          type="button"
          :aria-pressed="filter === option.value"
          @click="selectFilter(option.value)"
        >
          {{ option.label }}
        </button>
        <button
          ref="filtersButton"
          type="button"
          class="soft orders-filters-button"
          aria-haspopup="dialog"
          :data-active="sheetFilterLabel ? 'true' : undefined"
          @click="openFilters"
        >
          Filtros
        </button>
      </div>
      <label
        v-if="isAdmin && !deliveryFilter && filter !== STORE_FILTER"
        class="portfolio-seller"
      >
        Vendedor
        <select v-model="portfolioSeller">
          <option value="">Todos</option>
          <option
            v-for="seller in portfolioSellers"
            :key="seller.id"
            :value="seller.id"
          >
            {{ seller.name }}
          </option>
        </select>
      </label>
    </div>
    <div v-if="portfolioSellerError" class="portfolio-overview-error">
      <p role="status">Não foi possível carregar os vendedores.</p>
      <button type="button" class="quiet" @click="loadPortfolioSellers">
        Tentar novamente
      </button>
    </div>
    <div class="orders-result-line">
      <p
        v-if="sheetFilterLabel && !cutMode && !productionFilter"
        class="orders-active-filter"
      >
        <span class="sr-only">Filtro: </span>
        <FilterChip
          :label="sheetFilterLabel"
          :remove-label="`Limpar filtro ${sheetFilterLabel}`"
          @remove="clearFilter"
        />
      </p>
      <p class="filter-summary" role="status">
        {{ updating ? 'Atualizando pedidos…' : loading ? '' : resultLabel }}
      </p>
    </div>
    <AppHint
      v-if="searchNotice"
      tone="info"
      role="status"
      class="orders-search-notice"
      >{{ searchNotice }}</AppHint
    >
    <AppHint v-else-if="deliveryFilter" tone="info" class="orders-search-notice"
      >Buscar por nome, número ou telefone muda a visualização para todos os
      pedidos.</AppHint
    >

    <FilterSheet
      ref="filterSheet"
      title="Filtros"
      description="Escolha uma visualização por vez. Uma opção substitui a anterior."
      @apply="applySheetFilter"
      @clear="draftFilter = ''"
    >
      <fieldset
        v-for="group in FILTER_GROUPS"
        :key="group.legend"
        class="filter-sheet-group"
      >
        <legend>{{ group.legend }}</legend>
        <label
          v-for="option in group.options"
          :key="option.value"
          class="filter-sheet-option"
        >
          <input
            v-model="draftFilter"
            type="radio"
            name="orders-filter"
            :value="option.value"
          />
          {{ option.label }}
        </label>
      </fieldset>
    </FilterSheet>

    <section
      v-show="cutMode"
      id="cut-selection"
      class="portfolio-selection"
      aria-labelledby="cut-selection-title"
    >
      <div>
        <h2 id="cut-selection-title" ref="cutTitle" tabindex="-1">
          Selecione os pedidos para o corte
        </h2>
        <p>
          Selecione pedidos na arte ou na produção que ainda aguardam um mapa.
        </p>
      </div>
      <div class="portfolio-selection-actions">
        <p role="status">
          {{
            cutSelection.size
              ? `${cutSelection.size} ${cutSelection.size === 1 ? 'pedido selecionado' : 'pedidos selecionados'}`
              : 'Nenhum pedido selecionado'
          }}
        </p>
        <button type="button" @click="cancelCutMode">Cancelar</button>
        <button
          type="button"
          class="primary"
          aria-haspopup="dialog"
          :disabled="!cutSelection.size"
          @click="openCutPreview"
        >
          Conferir mapa
        </button>
      </div>
    </section>

    <p v-if="productionError" class="op-alert" role="alert">
      {{ productionError }}
    </p>

    <p v-if="pdfError" role="alert" class="op-alert">{{ pdfError }}</p>
    <div
      v-if="error && hasLoaded && errorMode !== 'more'"
      role="alert"
      class="audit-note"
    >
      <p>{{ error }}</p>
      <button
        type="button"
        :disabled="refreshing || loadingMore"
        @click="load(true)"
      >
        Tentar novamente
      </button>
    </div>
    <!-- PED-10: while another answer is on its way these rows are the previous
         ones: still there, so the page keeps its height, but out of reach. -->
    <div
      class="orders-results"
      :aria-busy="updating || undefined"
      :inert="updating"
    >
      <div v-if="loading && !hasLoaded" class="loading-state" role="status">
        Carregando pedidos…
      </div>
      <section
        v-else-if="error && !hasLoaded"
        class="surface empty-list"
        role="alert"
      >
        <h2>Pedidos indisponíveis</h2>
        <p>{{ error }}</p>
        <button type="button" @click="retryInitialLoad">
          Tentar novamente
        </button>
      </section>
      <section
        v-else-if="isEmpty && shownQueue && !shown.cut && !shown.query"
        class="surface empty-list"
        aria-live="polite"
      >
        <h2>Nenhum pedido na fila de produção</h2>
        <p>
          Pedidos confirmados aparecem aqui, pela entrega mais próxima, até
          serem marcados como entregues.
        </p>
        <button type="button" class="soft" @click="clearFilter">
          Limpar filtro
        </button>
      </section>
      <section
        v-else-if="isEmpty && shown.cut && !shown.query"
        class="surface empty-list"
      >
        <h2>Nenhum pedido disponível para corte</h2>
        <p>Confira se há pedidos na arte ou na produção para este vendedor.</p>
      </section>
      <section
        v-else-if="isEmpty"
        class="surface empty-list"
        aria-live="polite"
      >
        <template v-if="shown.query">
          <h2>Nenhum pedido encontrado</h2>
          <p>A busca não encontrou pedidos nesta visualização.</p>
          <button type="button" class="soft" @click="clearSearch">
            Limpar busca
          </button>
        </template>
        <template v-else-if="shown.filter">
          <h2>
            {{
              shownScope.firstPrint
                ? 'Nenhum pedido da loja aguarda primeira impressão'
                : shownScope.from
                  ? 'Nenhum pedido confirmado neste intervalo'
                  : 'Nenhum pedido com esse filtro'
            }}
          </h2>
          <p>Escolha outra visualização ou volte para todos os pedidos.</p>
          <button type="button" class="soft" @click="clearFilter">
            Limpar filtro
          </button>
        </template>
        <template v-else>
          <h2>Nenhum pedido por aqui</h2>
          <p>Crie um pedido quando o cliente confirmar que quer fechar.</p>
        </template>
      </section>
      <template v-else>
        <!-- Pesquisa UX 2026-10-15, achado 3: what still needs a person comes
             first; inside each group, exceptions and the nearest delivery. -->
        <section
          v-if="showPending && pendingOrders.length"
          class="surface section-gap"
          aria-labelledby="orders-pending-title"
        >
          <div class="panel-head">
            <h2 id="orders-pending-title">
              Pendentes
              <span class="badge" data-tone="warning">{{
                counts.pendente
              }}</span>
            </h2>
          </div>
          <div
            class="table-wrap list-scroll order-list"
            role="region"
            tabindex="0"
            aria-label="Pedidos pendentes"
          >
            <table class="data-table order-table">
              <thead>
                <tr>
                  <th scope="col" class="order-cell-number">Pedido</th>
                  <th scope="col">Cliente</th>
                  <th scope="col" class="order-cell-due">Entrega</th>
                  <th scope="col" class="order-cell-situation">Situação</th>
                  <th scope="col" class="num order-cell-quantity">Peças</th>
                  <th scope="col" class="num order-cell-value">Valor</th>
                  <th scope="col" class="order-cell-actions">Ações</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="order in pendingOrders"
                  :key="order.id"
                  class="clickable-row"
                  :data-order-row="order.id"
                  :data-exception="isException(order) || undefined"
                  @click="openOrder(order, $event)"
                >
                  <td class="order-cell-number">
                    <RouterLink
                      class="order-number-link"
                      :to="`/pedidos/${order.id}`"
                      :aria-label="`Abrir pedido ${order.number}`"
                      >#{{ order.number }}</RouterLink
                    >
                    <span class="badge order-card-status" data-tone="warning">{{
                      orderStatusLabel(order.status)
                    }}</span>
                  </td>
                  <td class="order-cell-customer">
                    <strong>{{ customerName(order) }}</strong>
                    <small class="order-context">{{
                      customerContext(order)
                    }}</small>
                  </td>
                  <td class="order-cell-due" data-label="Entrega">
                    <OrderListDeadline :deadline="due(order)" />
                  </td>
                  <td class="order-cell-situation" data-label="Situação">
                    <span
                      v-if="priority(order)"
                      class="badge"
                      :data-tone="clientWaiting(order) ? 'warning' : 'info'"
                      >{{ priority(order) }}</span
                    >
                    <small v-if="clientWaiting(order)" class="order-context">{{
                      clientWaiting(order)
                    }}</small>
                    <small class="order-context">{{ situation(order) }}</small>
                    <button
                      v-if="order.cutMap"
                      type="button"
                      class="portfolio-cut-history"
                      @click="cutMembership?.open(order, $event.currentTarget)"
                    >
                      Mapa de corte {{ order.cutMap.number
                      }}<span class="sr-only">
                        · Pedido {{ order.number }}</span
                      >
                    </button>
                  </td>
                  <td class="num order-cell-quantity" data-label="Peças">
                    {{ order.totalPieces }}
                  </td>
                  <td class="num order-cell-value" data-label="Valor">
                    <span class="order-amount">{{
                      amountLabel(order.finalAmountCents)
                    }}</span>
                  </td>
                  <td class="order-cell-actions">
                    <OrderListActions
                      v-if="order.receiptAvailable === true"
                      :order="order"
                      :pdf-busy-id="pdfBusyId"
                      @receipt="receiptPreview?.open(order, $event)"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section
          v-if="showConfirmed && confirmedOrders.length"
          class="surface section-gap portfolio-confirmed"
          aria-labelledby="orders-confirmed-title"
        >
          <div class="panel-head">
            <h2 id="orders-confirmed-title">
              {{ confirmedTitle }}
              <span class="badge" data-tone="success">{{
                confirmedCount
              }}</span>
            </h2>
          </div>
          <div
            v-for="group in confirmedGroups"
            :key="group.id"
            class="portfolio-deadline-group"
            :data-deadline-group="group.id"
          >
            <h3 v-if="group.id === 'delivered'">
              <button
                type="button"
                class="quiet"
                :aria-expanded="deliveredExpanded"
                aria-controls="portfolio-group-delivered"
                @click="deliveredExpanded = !deliveredExpanded"
              >
                <AppIcon name="chevron-down" /> {{ group.label }} ·
                {{ groupCount(group.orders.length) }}
              </button>
            </h3>
            <h3 v-else class="portfolio-deadline-heading">
              {{ group.label }}
              <span class="badge">{{ groupCount(group.orders.length) }}</span>
            </h3>
            <div
              v-show="group.id !== 'delivered' || deliveredExpanded"
              :id="`portfolio-group-${group.id}`"
              class="table-wrap list-scroll order-list"
              role="region"
              tabindex="0"
              :aria-label="group.label"
            >
              <table class="data-table order-table">
                <thead>
                  <tr>
                    <th scope="col" class="order-cell-number">Pedido</th>
                    <th scope="col">Cliente</th>
                    <th scope="col" class="order-cell-due">Entrega</th>
                    <th scope="col" class="order-cell-situation">Etapa</th>
                    <th scope="col" class="num order-cell-quantity">Peças</th>
                    <th scope="col" class="num order-cell-value">Valor</th>
                    <th scope="col" class="order-cell-actions">
                      {{ shown.cut ? 'Seleção' : 'Ações' }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="order in group.orders"
                    :key="order.id"
                    class="clickable-row"
                    :data-order-row="order.id"
                    :data-exception="isException(order) || undefined"
                    :data-selected="
                      (shown.cut && cutSelection.has(order.id)) || undefined
                    "
                    @click="openOrder(order, $event)"
                  >
                    <td class="order-cell-number">
                      <RouterLink
                        class="order-number-link"
                        :to="`/pedidos/${order.id}`"
                        :aria-label="`Abrir pedido ${order.number}`"
                        >#{{ order.number }}</RouterLink
                      >
                      <span
                        v-if="isStoreOrder(order) || order.isTest"
                        class="order-badges"
                      >
                        <!-- ADR 028: the shop's number next to the CRM's. -->
                        <span
                          v-if="isStoreOrder(order)"
                          class="badge"
                          data-tone="info"
                          >{{
                            order.storeNumber
                              ? `Loja · ${order.storeNumber}`
                              : 'Loja'
                          }}</span
                        >
                        <span
                          v-if="order.isTest"
                          class="badge"
                          data-tone="warning"
                          >Teste</span
                        >
                        <!-- LOJ-33: a new site order until its first print. -->
                        <span
                          v-if="storeFichaPending(order)"
                          class="badge"
                          data-tone="warning"
                          >Ficha ainda sem PDF</span
                        >
                      </span>
                      <span
                        class="badge order-card-status"
                        data-tone="success"
                        >{{ orderStatusLabel(order.status) }}</span
                      >
                    </td>
                    <td class="order-cell-customer">
                      <strong>{{ customerName(order) }}</strong>
                      <small class="order-context">{{
                        customerContext(order)
                      }}</small>
                    </td>
                    <td class="order-cell-due" data-label="Entrega">
                      <OrderListDeadline :deadline="due(order)" />
                    </td>
                    <td class="order-cell-situation" data-label="Etapa">
                      <span v-if="order.deliveredOn" class="portfolio-stage"
                        ><AppIcon name="truck" /> Entregue</span
                      >
                      <span v-else-if="stageFor(order)" class="portfolio-stage"
                        ><AppIcon :name="stageFor(order).icon" />
                        {{ stageFor(order).label }}</span
                      >
                      <span
                        v-else-if="order.productionEditable"
                        class="portfolio-stage"
                        >Etapa a confirmar</span
                      >
                      <template v-else>{{ situation(order) }}</template>
                      <small
                        v-if="fichaPrintedLabel(order)"
                        class="order-context"
                        >{{ fichaPrintedLabel(order) }}</small
                      >
                      <button
                        v-if="order.cutMap"
                        type="button"
                        class="portfolio-cut-history"
                        @click="
                          cutMembership?.open(order, $event.currentTarget)
                        "
                      >
                        Mapa de corte {{ order.cutMap.number
                        }}<span class="sr-only">
                          · Pedido {{ order.number }}</span
                        >
                      </button>
                    </td>
                    <td class="num order-cell-quantity" data-label="Peças">
                      {{ order.totalPieces }}
                    </td>
                    <td class="num order-cell-value" data-label="Valor">
                      <span class="order-amount">{{
                        amountLabel(order.finalAmountCents)
                      }}</span>
                    </td>
                    <td class="order-cell-actions">
                      <label
                        v-if="shown.cut && order.cutMapAvailable"
                        class="portfolio-cut-order"
                      >
                        <input
                          type="checkbox"
                          :checked="cutSelection.has(order.id)"
                          :disabled="
                            cutSelection.size >= 50 &&
                            !cutSelection.has(order.id)
                          "
                          @change="selectForCut(order, $event)"
                        />
                        Selecionar pedido
                        <span class="sr-only">{{ order.number }}</span>
                      </label>
                      <span v-else-if="shown.cut">{{
                        order.cutMap
                          ? 'Incluído no mapa'
                          : 'Seleção indisponível'
                      }}</span>
                      <OrderListActions
                        v-else
                        :order="order"
                        :stage="stageFor(order)"
                        :stage-busy="Boolean(productionBusy)"
                        :pdf-busy-id="pdfBusyId"
                        @pdf="generatePdf(order)"
                        @receipt="receiptPreview?.open(order, $event)"
                        @stage="
                          (stage, trigger) => changeStage(order, stage, trigger)
                        "
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </template>
      <div v-if="hasLoaded && loadedLabel" class="orders-more">
        <p class="orders-loaded" role="status">{{ loadedLabel }}</p>
        <p v-if="error && errorMode === 'more'" role="alert" class="op-alert">
          {{ error }}
        </p>
        <button
          v-if="nextCursor"
          ref="moreButton"
          class="load-more"
          type="button"
          :aria-disabled="loadingMore || refreshing || undefined"
          :aria-busy="loadingMore || undefined"
          @click="loadMore"
        >
          {{ loadingMore ? 'Carregando…' : 'Ver mais' }}
        </button>
      </div>
    </div>
    <OrderReceiptPreview
      ref="receiptPreview"
      :orders="items"
      :fallback-focus="receiptFocusFallback"
    />
    <OrderCutMapPreview
      ref="cutPreview"
      @orders-mapped="removeMappedOrders"
      @closed="restoreCutSelectionFocus"
    />
    <OrderDeliveryConfirm
      ref="deliveryConfirm"
      :deliver="deliver"
      @closed="afterDeliveryConfirm"
    />
    <OrderCutMapMembership ref="cutMembership" />
  </div>
</template>

<style scoped>
.clickable-row {
  cursor: pointer;
}
</style>
