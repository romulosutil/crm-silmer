// PED-02: what the order list keeps when a person opens an order and comes
// back. The filters live in the address, so a reload and the browser's Back
// button keep them. The search may hold a customer's name or phone: it never
// goes to the address nor to any storage. It stays in this module's memory,
// tied to the user, and only until the next visit to the list or the logout.

export const ORDERS_PATH = '/pedidos';

// ADRs 027 and 028: "Loja do site" narrows the list to the site shop's
// orders, all of them confirmed and paid through InfinitePay.
export const STORE_FILTER = 'loja';
// Painel ("Meus pedidos pendentes"): the session seller's pending orders.
export const MINE_FILTER = 'meus';
// Pesquisa UX 2026-10-15, achado 3: the production queue — confirmed orders
// (rule 10: only those print) not delivered yet and not tests, by the
// promised delivery. The API filters by status; the rest is read here.
export const PRODUCTION_FILTER = 'producao';
// Painel: confirmed orders whose promised day passed, or comes in the next
// seven days, read in promised order. The API answers one short list.
export const DELIVERY_FILTERS = Object.freeze({
  atrasada: 'overdue',
  proxima: 'due_soon',
});

const WHOLE_QUEUE = 'todos';
/** The name each production filter takes in `?producao=`. */
const PRODUCTION_NAMES = Object.freeze({
  late: 'atrasados',
  risk: 'em-risco',
  arte: 'arte',
  producao: 'producao',
  pronto: 'prontos',
});
/** What a Painel link may add to its filter: the period, the credit, the print. */
const SCOPE_KEYS = Object.freeze(['de', 'ate', 'credito', 'impressao']);
const ADDRESS_KEYS = Object.freeze([
  ...SCOPE_KEYS,
  'entrega',
  'origem',
  'producao',
  'status',
  'vendedor',
]);

/**
 * @typedef {{filter: string, production: string, scope: Record<string, string>, seller: string}} OrdersChoice
 */

/** @param {Record<string, any>} query @param {string} key */
function value(query, key) {
  const raw = query[key];
  return String((Array.isArray(raw) ? raw[0] : raw) ?? '');
}

/**
 * The list a link opens. LOJ-31: the Dashboard notice opens `?origem=loja`;
 * its indicators open `?status=`, `?entrega=` and `?vendedor=eu`.
 *
 * @param {Record<string, any>} query
 * @param {boolean} isAdmin only the manager chooses another seller's list.
 * @returns {OrdersChoice}
 */
export function readOrdersAddress(query, isAdmin) {
  const seller = value(query, 'vendedor');
  /** @type {OrdersChoice} */
  const choice = { filter: '', production: '', scope: {}, seller: '' };
  if (isAdmin && seller !== 'eu' && /^[\w.-]{1,128}$/u.test(seller))
    choice.seller = seller;
  for (const key of SCOPE_KEYS) {
    const raw = value(query, key);
    if (raw) choice.scope[key] = raw;
  }
  const delivery = value(query, 'entrega');
  const status = value(query, 'status');
  const production = value(query, 'producao');
  if (value(query, 'origem') === STORE_FILTER) choice.filter = STORE_FILTER;
  else if (seller === 'eu') choice.filter = MINE_FILTER;
  else if (Object.hasOwn(DELIVERY_FILTERS, delivery)) choice.filter = delivery;
  else if (['confirmado', 'pendente'].includes(status)) choice.filter = status;
  else if (production === WHOLE_QUEUE) choice.filter = PRODUCTION_FILTER;
  else
    choice.production =
      Object.entries(PRODUCTION_NAMES).find(
        ([, name]) => name === production,
      )?.[0] ?? '';
  return choice;
}

/**
 * The address of a list. Keys that are not filters stay as they are.
 *
 * @param {OrdersChoice} choice
 * @param {Record<string, any>} current the query in the address now.
 * @returns {Record<string, any>}
 */
export function ordersAddress(choice, current) {
  const query = { ...current };
  for (const key of ADDRESS_KEYS) delete query[key];
  const { filter, production, scope, seller } = choice;
  if (seller) query.vendedor = seller;
  if (production)
    query.producao =
      PRODUCTION_NAMES[
        /** @type {keyof typeof PRODUCTION_NAMES} */ (production)
      ];
  else if (filter === PRODUCTION_FILTER) query.producao = WHOLE_QUEUE;
  else if (filter === STORE_FILTER) query.origem = STORE_FILTER;
  else if (filter === MINE_FILTER) {
    query.status = 'pendente';
    query.vendedor = 'eu';
  } else if (Object.hasOwn(DELIVERY_FILTERS, filter)) query.entrega = filter;
  else if (filter) query.status = filter;
  return { ...query, ...scope };
}

/** Tells two addresses of the list apart. @param {Record<string, any>} query */
export function ordersAddressKey(query) {
  return JSON.stringify(ADDRESS_KEYS.map((key) => value(query, key)));
}

/** The place of this page in the tab's history (vue-router numbers it). */
export function historyPosition() {
  return Number(globalThis.history?.state?.position ?? -1);
}

/**
 * @typedef {{orderId: string, position: number, userId: string, state: any}} OrdersVisit
 */
/** @type {OrdersVisit|null} */
let visit = null;
let returned = false;
let stopWatching = () => {};

function forgetOrdersVisit() {
  visit = null;
  returned = false;
  stopWatching();
  stopWatching = () => {};
}

/**
 * Keeps the list while one of its orders is open. Only coming back from that
 * order restores it: the browser's Back button, or a link to the list inside
 * the order page. The menu opens a clean list, and the login page (a logout or
 * an expired session) drops what was kept.
 *
 * @param {import('vue-router').Router} router
 * @param {OrdersVisit} value
 */
export function rememberOrdersVisit(router, value) {
  forgetOrdersVisit();
  visit = value;
  let trailClicked = false;
  /** @param {MouseEvent} event */
  const followClick = (event) => {
    const link =
      event.target instanceof globalThis.Element
        ? event.target.closest('a[href]')
        : null;
    trailClicked =
      link?.getAttribute('href') === ORDERS_PATH &&
      link.closest('#main-content') !== null;
  };
  document.addEventListener('click', followClick, true);
  const stopRouter = router.afterEach((to, from, failure) => {
    if (failure) return;
    if (to.path === '/') forgetOrdersVisit();
    else if (to.path === ORDERS_PATH)
      returned =
        from.params.orderId === value.orderId &&
        (trailClicked || historyPosition() === value.position);
  });
  stopWatching = () => {
    document.removeEventListener('click', followClick, true);
    stopRouter();
  };
}

/**
 * Hands over the kept list, once.
 *
 * @param {string|undefined} userId
 * @returns {any|null}
 */
export function takeOrdersVisit(userId) {
  const state =
    visit && returned && userId && visit.userId === userId ? visit.state : null;
  forgetOrdersVisit();
  return state;
}

/**
 * Where a row sits on the screen and inside its own scrolling table.
 *
 * @param {Element} row
 */
export function rowPlace(row) {
  const { top } = row.getBoundingClientRect();
  const region = row.closest('.order-list');
  return { inner: region ? top - region.getBoundingClientRect().top : 0, top };
}

/**
 * Puts a row back where it was, whatever came in above it.
 *
 * @param {Element} row @param {{inner: number, top: number}} place
 */
export function holdRow(row, place) {
  const region = row.closest('.order-list');
  if (region) region.scrollTop += rowPlace(row).inner - place.inner;
  globalThis.scrollBy({
    behavior: 'instant',
    top: rowPlace(row).top - place.top,
  });
}

/** Seen by the person now, inside the table and on the screen. @param {Element} row */
export function rowInView(row) {
  const { bottom, height, top } = row.getBoundingClientRect();
  if (!height) return false;
  const middle = (top + bottom) / 2;
  const region = row.closest('.order-list')?.getBoundingClientRect();
  return (
    middle >= Math.max(0, region?.top ?? 0) &&
    middle <= Math.min(globalThis.innerHeight, region?.bottom ?? Infinity)
  );
}
