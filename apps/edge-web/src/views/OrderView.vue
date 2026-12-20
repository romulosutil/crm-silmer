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
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
} from 'vue-router';
import OrderCancelAction from '../components/order/OrderCancelAction.vue';
import OrderReceiptPreview from '../components/order/OrderReceiptPreview.vue';
import OrderMoreActions from '../components/order/OrderMoreActions.vue';
import OrderWhatsAppPdfAction from '../components/order/OrderWhatsAppPdfAction.vue';
import OrderOlistSection from '../components/order/OrderOlistSection.vue';
import OrderPriceBreakdown from '../components/order/OrderPriceBreakdown.vue';
import OrderBillingSummary from '../components/order/OrderBillingSummary.vue';
import OrderClosingSection from '../components/order/OrderClosingSection.vue';
import OrderBillingSection from '../components/order/OrderBillingSection.vue';
import OrderArtworkSection from '../components/order/OrderArtworkSection.vue';
import OrderIcon from '../components/order/OrderIcon.vue';
import OrderInfoStrips from '../components/order/OrderInfoStrips.vue';
import OrderItemsSection from '../components/order/OrderItemsSection.vue';
import OrderMilestonesSection from '../components/order/OrderMilestonesSection.vue';
import OrderObservationsSection from '../components/order/OrderObservationsSection.vue';
import OrderProgress from '../components/order/OrderProgress.vue';
import OrderStoreDetails from '../components/order/OrderStoreDetails.vue';
import OrderStoreCorrection from '../components/order/OrderStoreCorrection.vue';
import OrderSummarySection from '../components/order/OrderSummarySection.vue';
import OrderShippingEstimate from '../components/order/OrderShippingEstimate.vue';
import { commandKey, request } from '../lib/api-client.js';
import { freightFieldText } from '../lib/order-freight.js';
import { isOperationUncertain } from '../lib/olist-progress.js';
import { usePhone } from '../lib/media-query.js';
import {
  canSharePdf,
  downloadPdf,
  getOrderPdf,
  pdfFile,
  sharePdf,
} from '../lib/order-pdf.js';
import {
  amountLabel,
  fabLabel,
  isStoreOrder,
  joinPt,
  nextOrderStep,
  ORDER_REVIEW_SECTION,
  orderStatusLabel,
  orderSteps,
  PRINT_LOCKED_REASON,
  STORE_ORIGIN_LABEL,
  storeFichaPending,
  storeProductLabel,
} from '../lib/order-format.js';

/**
 * PFI-18 (RFC 024): the sections of the phone accordion, in page order, and
 * the hash that opens each one again (`/pedidos/<id>#itens`).
 */
const SECTION_HASHES = Object.freeze({
  summary: 'resumo',
  milestones: 'datas',
  items: 'itens',
  artwork: 'arte',
  observations: 'observacoes',
  service: 'atendimento',
  billing: 'cobrancas',
});

/**
 * PED-01: what saves in place on this page, with the write sections each part
 * sends and the name the seller reads on screen.
 */
const SAVED_PARTS = Object.freeze([
  { section: 'freight', title: 'Frete', writes: ['freight'] },
  { section: 'summary', title: 'Resumo do pedido', writes: ['summary'] },
  {
    section: 'items',
    title: 'Itens e especificações',
    writes: ['items', 'size-pricing'],
  },
  { section: 'artwork', title: 'Arte do pedido', writes: ['artwork'] },
  {
    section: 'observations',
    title: 'Observações do pedido',
    writes: ['observations'],
  },
]);

const LIVE_REFRESH_DELAY_MS = 250;

const props = defineProps({
  fromConversationId: { type: String, default: '' },
  fromClientId: { type: String, default: '' },
  orderId: { type: String, required: true },
});

const liveEvent = inject('liveEvent', ref(null));
const sessionUser = inject('sessionUser', ref({}));
const notify = inject('notify', () => {});
const heading = ref(null);
const order = ref(null);
const billingState = ref({ ready: false, managed: false, available: false });
provide('orderBillingState', billingState);
const loading = ref(true);
const notFound = ref(false);
const error = ref('');
const pdfError = ref('');
const pdfBusy = ref(false);
/** @type {import('vue').Ref<{open:(order:any,trigger:EventTarget|null)=>Promise<void>}|null>} */
const receiptPreview = ref(null);
const receiptPreparing = ref(false);
const receiptError = ref('');
const pendingSectionWrites = ref(0);
const pendingOrderCommands = ref(0);
const failedSectionWrites = ref(new Set());
/** The freight is a command of its own, outside the sections (ADR 080). */
const failedFreight = ref(false);
let viewDisposed = false;
/** Resolves when this order leaves the screen, so no wait outlives it. */
let orderGone = Promise.resolve();
let announceOrderGone = () => {};
function trackOrder() {
  announceOrderGone();
  orderGone = new Promise((resolve) => {
    announceOrderGone = () => resolve(undefined);
  });
}
trackOrder();
watch(() => props.orderId, trackOrder);

function receiptFocusFallback() {
  return heading.value;
}

function blurDraft() {
  const focused = globalThis.document.activeElement;
  if (
    focused instanceof HTMLElement &&
    focused.matches('input,textarea,select,[contenteditable="true"]')
  ) {
    focused.blur();
    return true;
  }
  return false;
}

/**
 * RCP-09, PED-01: blur saves before the click; waits for the complete queue,
 * not one snapshot. A write answers or fails, never rejects here, and the
 * wait ends with the order on screen.
 *
 * @returns {Promise<boolean>} false when this order is no longer on screen
 */
async function settleWrites() {
  const id = props.orderId;
  await nextTick();
  do {
    blurDraft();
    await nextTick();
    await Promise.race([
      Promise.allSettled([sectionWrites, orderCommands]),
      orderGone,
    ]);
    // A section sends its next queued save a few microtasks after an answer.
    await new Promise((resolve) => globalThis.setTimeout(resolve));
    if (viewDisposed || props.orderId !== id) return false;
    // A seller may continue typing while an earlier save is slow. Blur that
    // field too, then drain the save it starts before going on.
  } while (
    pendingSectionWrites.value > 0 ||
    pendingOrderCommands.value > 0 ||
    blurDraft()
  );
  return true;
}

/** @param {Event} event */
async function openReceipt(event) {
  if (
    receiptPreparing.value ||
    generatePreparing.value ||
    pendingOrderCommands.value > 0 ||
    order.value?.receiptAvailable !== true
  )
    return;
  const trigger = event.currentTarget;
  receiptPreparing.value = true;
  receiptError.value = '';
  try {
    if (!(await settleWrites())) return;
    if (editingSection.value !== '' || failedSectionWrites.value.size > 0) {
      receiptError.value =
        'Corrija ou salve novamente as seções com erro antes de abrir o recibo.';
      return;
    }
    if (order.value?.receiptAvailable !== true) {
      receiptError.value = 'Seu acesso ao recibo mudou. Atualize o pedido.';
      return;
    }
    await receiptPreview.value?.open(order.value, trigger);
  } finally {
    receiptPreparing.value = false;
  }
}

/* ------------------------ PED-01 / PED-04: unsaved ------------------------ */

const generatePreparing = ref(false);
/** Why "Gerar pedido" did not go on, said next to the button. */
const generateError = ref('');
const savingBeforeGenerate = computed(
  () =>
    generatePreparing.value &&
    (pendingSectionWrites.value > 0 || pendingOrderCommands.value > 0),
);

/** @typedef {{section: string, title: string, error: Element|null}} FailedSave */

/**
 * What the seller typed and the server does not have, after a failed save.
 * The error on screen is the truth: a field put back to the saved value
 * clears it with no write, and another field of the same section may save
 * while the failed one still waits. An error that offers "Tentar de novo" or
 * "Recarregar pedido" is a failed save; one without it (art, freight) counts
 * when the last write of that part failed. A malformed value was never sent:
 * only `invalid` counts it.
 *
 * @param {{invalid?: boolean}} [options]
 * @returns {FailedSave[]}
 */
function failedSaves({ invalid = false } = {}) {
  const doc = globalThis.document;
  return SAVED_PARTS.flatMap(({ section, title, writes }) => {
    const root =
      section === 'freight'
        ? doc?.querySelector('.op-value')
        : doc?.getElementById(`order-${section}-title`)?.closest('section');
    // The freight keeps the error of a refused "Usar cotação" with nothing
    // typed: the field still shows the order's value, so nothing is unsaved.
    if (section === 'freight' && !freightDiffers(root)) return [];
    // "Digite o nome da opção" speaks of the catalog, not of this order.
    const errors = Array.from(
      root?.querySelectorAll('.op-field-error[role="alert"]') ?? [],
    ).filter((one) => !one.closest('.catalog-picker'));
    const failed = writes.some((name) =>
      name === 'freight'
        ? failedFreight.value
        : failedSectionWrites.value.has(name),
    );
    const error =
      errors.find((one) => one.querySelector('button')) ??
      (failed || invalid ? errors[0] : undefined);
    // With another section in "Editar" this one is in reading and shows no
    // error, but what was typed is still waiting.
    if (!error && !(failed && editingSection.value !== '')) return [];
    return [{ error: error ?? null, section, title }];
  });
}

/** @param {Element|null|undefined} root the freight's group */
function freightDiffers(root) {
  const field = root?.querySelector('input');
  if (!field) return false;
  const { amounts, freight } = order.value ?? {};
  return (
    field.value.trim() !==
    freightFieldText(Number(amounts?.freightCents ?? 0), freight?.source)
  );
}

/** The field an error speaks of, found by the description that ties them. */
/** @param {Element} error @returns {HTMLElement|null} */
function failedField(error) {
  /** @type {Element|null} */
  let node = error;
  while (node && !node.matches('section')) {
    if (node.id) {
      const named = Array.from(
        globalThis.document.querySelectorAll(
          `[aria-describedby~="${globalThis.CSS.escape(node.id)}"]`,
        ),
      );
      const field =
        named.find((one) => one.getAttribute('aria-invalid') === 'true') ??
        named[0];
      if (field)
        return /** @type {HTMLElement|null} */ (
          field.matches('fieldset') ? field.querySelector('input') : field
        );
    }
    node = node.parentElement;
  }
  return error.querySelector('button');
}

/** Opens the section of a failed save and puts the focus on its field. */
/** @param {FailedSave} [failure] */
async function goToFailedSave(failure) {
  if (!failure) return;
  await revealSection(failure.section);
  await nextTick();
  const field = failure.error?.isConnected ? failedField(failure.error) : null;
  field?.focus({ preventScroll: true });
  field?.scrollIntoView?.({ block: 'center' });
}

/** @param {FailedSave[]} failures */
function failedTitles(failures) {
  return joinPt(failures.map(({ title }) => title));
}

/**
 * PED-01: what is on screen is what gets generated. Leaves the field in
 * focus, waits for the saves and refuses while one of them failed or a value
 * on screen is malformed.
 *
 * @returns {Promise<boolean>} whether "Gerar pedido" may go on
 */
async function prepareGenerate() {
  if (generatePreparing.value || receiptPreparing.value) return false;
  generatePreparing.value = true;
  generateError.value = '';
  /** @type {FailedSave[]} */
  let failures;
  try {
    if (!(await settleWrites())) return false;
    failures = failedSaves({ invalid: true });
  } finally {
    generatePreparing.value = false;
  }
  if (failures.length > 0) {
    generateError.value = `Não foi salvo: ${failedTitles(failures)}. Resolva o erro no campo antes de gerar.`;
    await goToFailedSave(failures[0]);
    return false;
  }
  // design.md §15: the seller may have opened another dialog meanwhile.
  return globalThis.document.querySelector(':modal') === null;
}

/** The reason beside the button goes away with the error it points to. */
function recheckGenerateError() {
  if (generateError.value === '') return;
  globalThis.setTimeout(() => {
    if (!viewDisposed && failedSaves({ invalid: true }).length === 0)
      generateError.value = '';
  });
}
watch(
  [pendingSectionWrites, pendingOrderCommands, order],
  recheckGenerateError,
);

const leaveDialog = ref(null);
const leaveStay = ref(null);
const leaveTitles = ref('');
/** @type {((leave: boolean) => void)|null} */
let answerLeave = null;
/** @type {Element|null} */
let leaveOpener = null;

/**
 * PED-04: leaving drops what a failed save left only on screen, so it asks
 * first. A save still on its way goes on by itself and asks nothing; an ended
 * session has nothing left to keep.
 *
 * @returns {boolean|Promise<boolean>}
 */
function confirmLeave() {
  if (!sessionUser.value?.id) return true;
  const failures = failedSaves();
  if (failures.length === 0) return true;
  answerLeave?.(false);
  answerLeave = null;
  if (leaveTitles.value === '') {
    if (globalThis.document.querySelector(':modal')) {
      notify(
        'Há uma alteração não salva. Feche a janela aberta antes de sair.',
      );
      return false;
    }
    leaveOpener = globalThis.document.activeElement;
  }
  leaveTitles.value = failedTitles(failures);
  void nextTick(() => {
    if (leaveDialog.value && !leaveDialog.value.open)
      leaveDialog.value.showModal();
    leaveStay.value?.focus();
  });
  return new Promise((resolve) => {
    answerLeave = resolve;
  });
}

/**
 * Esc stays and gives the focus back to what asked to leave; "Ficar e
 * corrigir" stays and goes to the field.
 *
 * @param {boolean} leave @param {boolean} [fix]
 */
async function closeLeave(leave, fix = false) {
  const answer = answerLeave;
  const opener = leaveOpener;
  answerLeave = null;
  leaveOpener = null;
  leaveDialog.value?.close();
  leaveTitles.value = '';
  answer?.(leave);
  if (leave) return;
  await nextTick();
  if (
    !fix &&
    opener instanceof HTMLElement &&
    opener.isConnected &&
    opener !== globalThis.document.body
  ) {
    opener.focus();
    return;
  }
  // On a phone the link may have come from the shell's "Mais" sheet, which
  // would stay over the field.
  const more = globalThis.document.querySelector(
    '#more-toggle[aria-expanded="true"]',
  );
  if (more instanceof HTMLElement) more.click();
  await goToFailedSave(failedSaves()[0]);
}

// The shell mounts the page again for every address, so an update of the same
// route drops the drafts just like leaving it.
onBeforeRouteLeave(confirmLeave);
onBeforeRouteUpdate(confirmLeave);

/** @param {BeforeUnloadEvent} event */
function warnBeforeUnload(event) {
  if (!sessionUser.value?.id || failedSaves().length === 0) return;
  event.preventDefault();
  event.returnValue = '';
}

/** @type {import('vue').Ref<{open: (opener: EventTarget|null) => void}|null>} */
const cancelAction = ref(null);
const shareAvailable = canSharePdf();
// PFI-06: one section in edit at a time, decided here so two open forms can
// never disagree about the version they are saving over.
const editingSection = ref('');
const editingVersion = ref(null);
const olistOperation = ref(null);
// ADR 016: "Gerar pedido" sends the seller to the section that fills a
// missing point; the section opens its own editor when it can.
/** @type {import('vue').Ref<{section: string, at: number}|null>} */
const editRequest = ref(null);
const closingSection = ref(null);
/** @type {import('vue').Ref<HTMLElement|null>} */
const footerStep = ref(null);
const route = useRoute();
const router = useRouter();
// PFI-18: up to 768 px the sections form an accordion, one open at a time.
const isPhone = usePhone();
const openSection = ref('');
let sectionChosen = false;
let revealOnLoad = false;
let controller;
let forcedLoadInFlight = false;
let refreshTimer = 0;
/** @type {{id:string,version:number,file:File}|null} */
let readyPdf = null;
let pendingLiveRefresh = false;
let headingAnnounced = false;

const isPending = computed(() => order.value?.status === 'pendente');
// ADR 027: a site shop order is born confirmed and locked; the page shows it
// read only, with its simplified ficha to download.
const isStore = computed(() => isStoreOrder(order.value));
const canPrintCompact = computed(
  () => order.value?.status === 'confirmado' && !isStore.value,
);
const primaryPdfLabel = computed(() =>
  isStore.value ? 'Gerar PDF' : 'PDF para impressão',
);
const isAdmin = computed(() =>
  (sessionUser.value?.capabilities ?? []).includes('COMMERCIAL_ADMIN'),
);
/**
 * PAU-01: editing follows the conversation owner (D08). A reader who is
 * neither the owner nor an administrator sees the whole page, and no button
 * that the API would refuse with 403.
 */
const commercialAccess = computed(
  () =>
    Boolean(order.value) &&
    (isAdmin.value || order.value.seller?.id === sessionUser.value?.id),
);
const olistLocked = computed(() =>
  Boolean(
    order.value?.olistLocked ||
    olistOperation.value?.unavailable ||
    (olistOperation.value &&
      (isOperationUncertain(olistOperation.value) ||
        !['invalidated', 'rejected'].includes(olistOperation.value.state))),
  ),
);
const canEdit = computed(
  () =>
    commercialAccess.value && !order.value?.cancelledAt && !olistLocked.value,
);
// OLIST-T13 (ADR 068): cancelling follows the commercial ACL (owner or admin;
// the Olist checkbox grants nothing, a store order asks for an admin) and
// stops at any Olist lock — sent, linked, reserved or uncertain.
const canCancel = computed(
  () =>
    commercialAccess.value &&
    !order.value?.cancelledAt &&
    !olistLocked.value &&
    (!isStore.value || isAdmin.value),
);
const statusLabel = computed(() =>
  order.value?.cancelledAt
    ? 'Cancelado'
    : orderStatusLabel(order.value?.status),
);
const canEditMilestones = computed(
  () => commercialAccess.value && !order.value?.cancelledAt,
);
const canConfirm = computed(
  () =>
    commercialAccess.value &&
    !order.value?.cancelledAt &&
    (!olistLocked.value || order.value?.olistConfirmationAllowed === true),
);
const olistEnabled = computed(() => sessionUser.value?.olistEnabled === true);
const customerName = computed(
  () => order.value?.ficha?.summary?.cliente || 'Cliente não informado',
);
const orderContext = computed(() => {
  if (isStore.value) {
    const product = storeProductLabel(order.value);
    return product ? `${STORE_ORIGIN_LABEL} · ${product}` : STORE_ORIGIN_LABEL;
  }
  const event = order.value?.ficha?.summary?.nome || 'Sem evento';
  const seller = order.value?.seller?.name;
  return seller ? `${event} · com ${seller}` : event;
});
// PFI-15 (RFC 024): the real steps to generate, for whoever may generate.
const steps = computed(() => orderSteps(order.value));
const nextStep = computed(() => nextOrderStep(order.value));
const nextStepNumber = computed(
  () => steps.value.findIndex((step) => step.key === nextStep.value?.key) + 1,
);
const showProgress = computed(
  () =>
    isPending.value &&
    canEdit.value &&
    !isStore.value &&
    steps.value.length > 0,
);
/**
 * Mobile first (PO, 15/10/2026): on a phone the page's main action stays in
 * a fixed footer — the next step while one is missing and "Gerar pedido" once
 * none is (PFI-16), for whoever may confirm a pending order, and the primary
 * PDF action once it is confirmed. It steps aside while a section is being
 * edited, so the editor's own Salvar and Cancelar stay in reach.
 */
const mobileAction = computed(() => {
  if (!order.value || editingSection.value !== '' || order.value.cancelledAt)
    return '';
  if (
    isPhone.value &&
    openSection.value === 'billing' &&
    billingState.value.available
  )
    return '';
  if (!isPending.value) return 'pdf';
  if (!canConfirm.value || isStore.value) return '';
  return nextStep.value ? 'step' : 'generate';
});
/** The conversation this order came from, opened directly in the Inbox. */
const conversationLink = computed(() => {
  const id = order.value?.conversationId || props.fromConversationId;
  return id ? `/inbox/${encodeURIComponent(id)}` : '';
});
// PED-RD-02: the header's key facts are the one place that says delivery,
// pieces and value; an absent value shows "—".
const deliveryFact = computed(() => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(
    String(order.value?.ficha?.summary?.data_entrega_confirmada ?? ''),
  );
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
});
const valueFact = computed(() => {
  const pricing = order.value?.pricing;
  if (
    pricing?.complete === true &&
    Number.isSafeInteger(pricing.totalCents) &&
    pricing.totalCents > 0
  )
    return amountLabel(pricing.totalCents);
  return amountLabel(order.value?.finalAmountCents);
});

/**
 * What a failed write means to the seller. The message is chosen here, next
 * to the version the page is holding, so every section says the same thing
 * about the same code.
 *
 * @param {any} cause
 */
function describeWriteError(cause) {
  const status = Number(cause?.status);
  const code = String(cause?.code ?? '');
  if (status === 409)
    return 'Este pedido mudou. Cancele a edição para ver a versão atual.';
  if (status === 403) return 'Este pedido é de outro vendedor.';
  if (code === 'INVALID_AMOUNT') return 'Use o formato 4.820,00.';
  if (code === 'INVALID_DATE') return 'Use uma data até hoje.';
  if (status >= 500) return 'Serviço indisponível no momento.';
  return 'Não foi possível salvar esta seção.';
}

/**
 * PFI-06: a section is written whole, over the version the page is showing.
 * The answer carries the new order, so the page never guesses what the server
 * derived (totals, what is missing) from the change.
 *
 * @param {string} section @param {unknown} value
 */
function saveSection(section, value) {
  // PED-RD-12: sections edited in place save on blur, so two of them may be
  // typed over the same order; each write reads its version only once the
  // one before it has answered.
  pendingSectionWrites.value += 1;
  const turn = sectionWrites
    .then(() => writeSection(section, value))
    .finally(() => {
      pendingSectionWrites.value -= 1;
    });
  sectionWrites = turn.then(
    () => undefined,
    () => undefined,
  );
  return turn;
}

/** @type {Promise<void>} */
let sectionWrites = Promise.resolve();
/** The commands sent and not yet answered; the freight is one of them. */
/** @type {Promise<unknown>} */
let orderCommands = Promise.resolve();

/** @param {string} section @param {unknown} value */
async function writeSection(section, value) {
  const sentVersion = editingVersion.value ?? order.value.version;
  try {
    const response = await request(
      `/api/v1/orders/${encodeURIComponent(props.orderId)}/sections/${section}`,
      {
        body: { expectedVersion: sentVersion, value },
        idempotencyKey: commandKey(),
        method: 'PATCH',
      },
    );
    order.value = response.data.order;
    failedSectionWrites.value.delete(section);
    // EDIT-01: a save of a section edited in place may still be in flight
    // when another section opens its editor over the same version; that
    // editor then rides the version this answer brought, not a stale one.
    if (editingVersion.value !== null && editingVersion.value === sentVersion) {
      editingVersion.value = order.value?.version ?? null;
    }
    return { ok: true };
  } catch (cause) {
    failedSectionWrites.value.add(section);
    if (Number(cause?.status) === 409) {
      // With no editor open nothing waits for Salvar or Cancelar: the page
      // refreshes now, so the next in-place save does not meet the same 409.
      if (editingSection.value === '') scheduleLiveRefresh();
      else pendingLiveRefresh = true;
    }
    return {
      code: String(/** @type {any} */ (cause)?.code ?? ''),
      fields: /** @type {any} */ (cause)?.problem?.fields ?? [],
      index: /** @type {any} */ (cause)?.problem?.index,
      message: describeWriteError(cause),
      ok: false,
    };
  }
}

/**
 * PCL-04/PCL-07: the only two transitions of the order, both human. They ride
 * the version the page is showing, so a confirmation typed over a stale screen
 * loses to a 409 instead of overwriting the winner (PCL-09).
 *
 * @param {'confirm'|'reopen'} action @param {Record<string, unknown>} body
 */
function runCommand(action, body) {
  const turn = sendCommand(action, body);
  orderCommands = Promise.allSettled([orderCommands, turn]);
  return turn;
}

/** @param {string} action @param {Record<string, unknown>} body */
async function sendCommand(action, body) {
  pendingOrderCommands.value += 1;
  if (action === 'freight') failedFreight.value = false;
  try {
    const response = await request(
      `/api/v1/orders/${encodeURIComponent(props.orderId)}/${action}`,
      {
        body: {
          ...body,
          expectedVersion: body.expectedVersion ?? order.value.version,
        },
        idempotencyKey: commandKey(),
        method: 'POST',
      },
    );
    order.value = response.data.order;
    return { ok: true };
  } catch (cause) {
    if (action === 'freight') failedFreight.value = true;
    if (Number(cause?.status) === 409) scheduleLiveRefresh();
    return {
      code: String(/** @type {any} */ (cause)?.code ?? ''),
      fields: /** @type {any} */ (cause)?.problem?.fields ?? [],
      message: describeWriteError(cause),
      ok: false,
      // 0 when the request never reached the server (connection lost).
      status: Number(/** @type {any} */ (cause)?.status) || 0,
    };
  } finally {
    pendingOrderCommands.value -= 1;
  }
}

/**
 * PFI-19: the server refused "Gerar o pedido" for a blocker outside the
 * dialog. The order is read again so the progress counts what the server
 * counts, and the focus goes to the button of the next step — the progress's
 * on a wide screen, the fixed footer's on a phone. Without a step to show,
 * the closing panel names the blockers ("Revisar pendências").
 */
async function revisitNextStep() {
  await load(true);
  await nextTick();
  const doc = globalThis.document;
  const target = nextStep.value
    ? [footerStep.value, doc?.querySelector('.op-progress-go')].find(
        (button) => button && button.getClientRects().length > 0,
      )
    : null;
  if (!target) {
    goToSection(ORDER_REVIEW_SECTION);
    return;
  }
  target.scrollIntoView?.({ block: 'center' });
  target.focus({ preventScroll: true });
}

/**
 * PLA-04 (ADR 008): paid and delivered travel together over the version the
 * page is showing, pending or confirmed.
 *
 * @param {{paidOn: string|null, deliveredOn?: string|null, paymentReviewed?: boolean}} value
 */
async function saveMilestones(value) {
  try {
    const response = await request(
      `/api/v1/orders/${encodeURIComponent(props.orderId)}/milestones`,
      {
        body: {
          ...value,
          expectedVersion: editingVersion.value ?? order.value.version,
        },
        idempotencyKey: commandKey(),
        method: 'PATCH',
      },
    );
    order.value = response.data.order;
    return { ok: true };
  } catch (cause) {
    if (Number(cause?.status) === 409) scheduleLiveRefresh();
    return {
      code: String(/** @type {any} */ (cause)?.code ?? ''),
      fields: /** @type {any} */ (cause)?.problem?.fields ?? [],
      message: describeWriteError(cause),
      ok: false,
    };
  }
}

/** DTL-10/11: the dialog freezes the target, version and idempotency key.
 * @param {{orderId:string,expectedVersion:number,idempotencyKey:string,deliveredOn?:string}} context
 */
async function confirmDelivery(context) {
  if (props.orderId !== context.orderId || order.value?.id !== context.orderId)
    return {
      ok: false,
      status: 409,
      message:
        'O pedido selecionado mudou. Feche a confirmação e revise o pedido atual.',
    };
  try {
    const response = await request(
      `/api/v1/orders/${encodeURIComponent(context.orderId)}/delivery-confirmation`,
      {
        method: 'POST',
        body: {
          expectedVersion: context.expectedVersion,
          ...(Object.hasOwn(context, 'deliveredOn')
            ? { deliveredOn: context.deliveredOn }
            : {}),
        },
        idempotencyKey: context.idempotencyKey,
      },
    );
    if (props.orderId !== context.orderId)
      return {
        ok: false,
        status: 409,
        message: 'O pedido selecionado mudou. Confira o pedido atual.',
      };
    if (Number(response.data.order.version) < Number(order.value?.version))
      return {
        ok: false,
        status: 409,
        message:
          'O pedido mudou durante a gravação. Atualize os dados e revise a entrega.',
      };
    order.value = response.data.order;
    return { ok: true, order: response.data.order };
  } catch (cause) {
    const status = Number(cause?.status) || 0;
    if (status === 409) scheduleLiveRefresh();
    return {
      ok: false,
      status,
      message:
        status === 409
          ? 'Este pedido mudou. Atualize os dados e revise a entrega antes de confirmar novamente.'
          : status === 403
            ? 'Sua permissão para confirmar esta entrega mudou. Atualize o pedido.'
            : status === 0 || status >= 500
              ? 'Não foi possível confirmar o resultado. Atualize o pedido antes de tentar novamente.'
              : 'Não foi possível confirmar a entrega. Atualize o pedido e revise os dados.',
    };
  }
}

/**
 * PIM-13/FPI-16: download either PDF or offer the detailed one to the share sheet.
 * @param {boolean} [share]
 * @param {'impressao'} [layout]
 */
async function generatePdf(share = false, layout) {
  if (pdfBusy.value || isPending.value || !order.value) return;
  const id = props.orderId;
  const { version, number } = order.value;
  const current = () =>
    !viewDisposed &&
    props.orderId === id &&
    order.value?.id === id &&
    order.value.version === version &&
    !isPending.value;
  if (!current()) return;
  pdfBusy.value = true;
  pdfError.value = '';
  const firstStorePdf = storeFichaPending(order.value);
  try {
    const cached =
      share && !layout && readyPdf?.id === id && readyPdf.version === version
        ? readyPdf.file
        : null;
    const fromCache = Boolean(cached);
    const file =
      cached ??
      pdfFile(
        await getOrderPdf(id, share ? version : undefined, layout),
        number,
        layout,
      );
    if (!current()) return;
    if (!fromCache) {
      if (!layout) readyPdf = share ? { id, version, file } : null;
      if (firstStorePdf && editingSection.value === '') await load(true);
    }
    if (share) {
      if (!current()) return;
      // Rendering may outlast the browser's gesture; a second tap shares the prepared file.
      if (
        !fromCache &&
        globalThis.navigator.userActivation?.isActive === false
      ) {
        pdfError.value =
          'PDF pronto. Toque em Compartilhar PDF novamente para escolher o WhatsApp.';
        return;
      }
      try {
        await sharePdf(file, number);
      } catch (cause) {
        if (cause?.name === 'AbortError') return;
        if (cause?.name === 'NotAllowedError' && !fromCache) {
          pdfError.value =
            'PDF pronto. Toque em Compartilhar PDF novamente para escolher o WhatsApp.';
          return;
        }
        if (!current()) return;
        downloadPdf(file);
        pdfError.value =
          'O compartilhamento não abriu. O PDF foi baixado para você encaminhar pelo WhatsApp.';
      }
    } else downloadPdf(file);
  } catch (cause) {
    if (viewDisposed || props.orderId !== id) return;
    pdfError.value =
      cause?.code === 'PRINT_FINANCIAL_TEXT_REVIEW_REQUIRED'
        ? 'Revise as informações financeiras nos textos do pedido antes de gerar a ficha da fábrica.'
        : cause?.code === 'VERSION_CONFLICT'
          ? 'O pedido mudou enquanto a ficha era preparada. Atualize o pedido e gere o PDF novamente.'
          : Number(cause?.status) === 409
            ? 'Este pedido foi reaberto. Atualize a página antes de gerar o PDF.'
            : 'Não foi possível gerar o PDF. Tente novamente.';
  } finally {
    pdfBusy.value = false;
  }
}

function downloadPrimaryPdf() {
  return generatePdf(false, canPrintCompact.value ? 'impressao' : undefined);
}

/**
 * PFI-15/PFI-16: the button of the next step opens the section that fills
 * it. Each section answers editRequest itself: it opens its own editor, or
 * only comes into view when it cannot open (PFI-06).
 *
 * "Revisar pendências" (a blocker this screen does not know) has no section
 * to open: it leads to the closing panel, whose "Falta para gerar" names it.
 * The focus moves to the panel's title unless it is already in the panel.
 *
 * @param {string} section
 */
function goToSection(section) {
  const gaps = order.value?.missingFields ?? [];
  if (
    section === 'items' &&
    !order.value?.ficha?.sizePricing &&
    order.value?.confirmedAt &&
    gaps.some((field) =>
      /^(?:sizePricing|priceBreakdown)(?:\.|$)/u.test(field),
    ) &&
    !gaps.some((field) => /^items(?:\[|$)/u.test(field))
  ) {
    const target = globalThis.document?.querySelector('.order-source h2');
    target?.scrollIntoView?.({ block: 'center' });
    target?.focus();
    return;
  }
  if (section !== ORDER_REVIEW_SECTION) {
    editRequest.value = { at: Date.now(), section };
    return;
  }
  const doc = globalThis.document;
  const title = doc?.getElementById('order-closing-title');
  const panel = title?.closest('section');
  (doc?.getElementById('closing-readiness') ?? panel)?.scrollIntoView?.({
    block: 'center',
  });
  if (title && !panel?.contains(doc.activeElement)) {
    title.focus({ preventScroll: true });
  }
}

/**
 * PED-RD-07: "Ver cobranças" in the rail opens the Cobranças chapter when
 * the phone accordion has it closed, brings it into view and puts the focus
 * on its heading: the accordion's toggle on a phone, the title on a wide page.
 */
async function showBilling() {
  await revealSection('billing');
  await nextTick();
  const doc = globalThis.document;
  const chapter = doc?.querySelector('section.billing-section');
  const target = isPhone.value
    ? chapter?.querySelector('.op-sheet-toggle')
    : chapter?.querySelector('#order-billing-title');
  if (!target) return;
  if (!isPhone.value) target.setAttribute('tabindex', '-1');
  target.scrollIntoView?.({ block: 'start' });
  target.focus({ preventScroll: true });
}

/** @param {string} section */
function isAccordionSection(section) {
  return Object.hasOwn(SECTION_HASHES, section);
}

/**
 * PFI-18: the open section is kept in the URL's hash, so a reload or the way
 * back resumes it, with no state of its own anywhere else. The hash is
 * written to the router's history directly: the shell keys each view by its
 * full path, hash included, so a router navigation would mount the page
 * again and drop the focus and any draft.
 *
 * @param {string} section
 */
function rememberSection(section) {
  if (!isPhone.value) return;
  const hash = isAccordionSection(section) ? `#${SECTION_HASHES[section]}` : '';
  const path = route.fullPath.replace(/#.*$/su, '');
  router.options.history.replace(`${path}${hash}`);
}

/**
 * PFI-18: the router has no scroll behaviour, so a section opened by the
 * hash, by the next step or by "Gerar pedido" is brought into view by its
 * head.
 *
 * @param {string} section
 */
function scrollToSection(section) {
  if (!isPhone.value) return;
  globalThis.document
    ?.getElementById(`order-${section}-title`)
    ?.closest('section')
    ?.scrollIntoView?.({ block: 'start' });
}

/**
 * PFI-18: the section the page opens with — the one named by the hash, else
 * the first step still missing (PFI-15), else the summary.
 */
function initialSection() {
  const hash = String(route.hash ?? '').replace(/^#/u, '');
  const named = Object.keys(SECTION_HASHES).find(
    (section) =>
      SECTION_HASHES[/** @type {keyof typeof SECTION_HASHES} */ (section)] ===
      hash,
  );
  if (named) return { reveal: true, section: named };
  const step = nextOrderStep(order.value);
  if (step && isAccordionSection(step.section)) {
    return { reveal: false, section: step.section };
  }
  return { reveal: false, section: 'summary' };
}

/**
 * PFI-18: opens one section and closes the other; the section in edit stays
 * open (isSectionOpen) until Salvar or Cancelar.
 *
 * @param {string} section
 */
async function revealSection(section) {
  if (!isAccordionSection(section)) return;
  if (openSection.value !== section) {
    openSection.value = section;
    rememberSection(section);
  }
  await nextTick();
  scrollToSection(section);
}

/**
 * PFI-18: a head opens its section or closes it. While a section is in edit
 * every head waits (PFI-06), so a draft is never hidden from its owner.
 *
 * @param {string} section
 */
function toggleSection(section) {
  if (!isPhone.value || editingSection.value !== '') return;
  if (!isAccordionSection(section)) return;
  openSection.value = openSection.value === section ? '' : section;
  rememberSection(openSection.value);
}

/**
 * PFI-18: every section is open on a wide screen; on a phone only the chosen
 * one and the one in edit.
 *
 * @param {string} section
 */
function isSectionOpen(section) {
  return (
    !isPhone.value ||
    openSection.value === section ||
    editingSection.value === section
  );
}

// The next step, "Gerar pedido" and the progress open the section they ask
// for before the section answers the request itself.
watch(editRequest, (next) => {
  if (next) void revealSection(next.section);
});

provide('orderEditing', {
  canEdit,
  canConfirm,
  canEditMilestones,
  command: runCommand,
  editingSection,
  editRequest,
  generateError,
  goToSection,
  isPhone,
  isSectionOpen,
  openSection,
  prepareGenerate,
  print: downloadPrimaryPdf,
  // EDIT-01: the way out of a version conflict in a section edited in place.
  // Resolves to whether the order was replaced.
  reload: () => load(true, true),
  /** @param {string} section */
  request(section) {
    editRequest.value = { at: Date.now(), section };
  },
  revisitNextStep,
  save: saveSection,
  saveMilestones,
  savingBeforeGenerate,
  confirmDelivery,
  async refresh() {
    await load(true);
    return { ok: !error.value, order: order.value };
  },
  /** @param {string} section */
  start(section) {
    if (refreshTimer) {
      globalThis.clearTimeout(refreshTimer);
      refreshTimer = 0;
      pendingLiveRefresh = true;
    }
    editingVersion.value = order.value?.version ?? null;
    editingSection.value = section;
    if (isAccordionSection(section) && openSection.value !== section) {
      openSection.value = section;
      rememberSection(section);
    }
  },
  stop() {
    editingSection.value = '';
    editingVersion.value = null;
    if (pendingLiveRefresh) {
      pendingLiveRefresh = false;
      scheduleLiveRefresh();
    }
  },
  toggleSection,
});

/**
 * @param {boolean} [silent]
 * @param {boolean} [force] EDIT-01: an explicit reload takes what the server
 *   answers, whatever version the page holds
 * @returns {Promise<boolean>} whether the order on the page was replaced
 */
async function load(silent = false, force = false) {
  // A background refresh never cancels an explicit reload in flight: the
  // reload will replace the order anyway, and cancelling it would leave the
  // "Recarregar pedido" error on screen with nothing reloaded.
  if (silent && !force && forcedLoadInFlight) return false;
  if (force && refreshTimer) {
    globalThis.clearTimeout(refreshTimer);
    refreshTimer = 0;
  }
  controller?.abort();
  const currentController = new AbortController();
  controller = currentController;
  if (force) forcedLoadInFlight = true;
  if (!silent) {
    loading.value = true;
    error.value = '';
  }
  let replaced = false;
  try {
    const response = await request(
      `/api/v1/orders/${encodeURIComponent(props.orderId)}`,
      { signal: currentController.signal },
    );
    // EDIT-01: a section edited in place saves without pausing the live
    // refresh; a refresh that left before the save must not bring the older
    // order back, or the next save would lose to a conflict of its own.
    const next = response.data.order;
    if (
      !silent ||
      force ||
      !order.value ||
      (!(Number(next?.version) < Number(order.value.version)) &&
        JSON.stringify(next) !== JSON.stringify(order.value))
    ) {
      order.value = next;
      if (force) {
        failedSectionWrites.value.clear();
        receiptError.value = '';
      }
      replaced = true;
    }
    notFound.value = false;
    error.value = '';
    // PFI-18: chosen once, with the first order read; a live refresh never
    // moves the seller to another section.
    if (!sectionChosen) {
      const initial = initialSection();
      openSection.value = initial.section;
      revealOnLoad = initial.reveal;
      sectionChosen = true;
    }
  } catch (cause) {
    if (cause?.name === 'AbortError') return false;
    if (Number(cause?.status) === 404) {
      notFound.value = true;
      order.value = null;
      return false;
    }
    error.value = order.value
      ? 'Não foi possível atualizar o pedido. Os dados exibidos podem estar desatualizados.'
      : 'Não foi possível carregar o pedido.';
  } finally {
    if (controller === currentController) {
      forcedLoadInFlight = false;
      loading.value = false;
      // The heading exists once the order or an error is known.
      if (!headingAnnounced) {
        await nextTick();
        heading.value?.focus();
        headingAnnounced = Boolean(heading.value);
      }
      // PFI-18: a section named by the hash comes into view once the page
      // has announced itself.
      if (revealOnLoad && order.value) {
        revealOnLoad = false;
        await nextTick();
        scrollToSection(openSection.value);
      }
    }
  }
  return replaced;
}

function retryInitialLoad() {
  headingAnnounced = false;
  void load();
}

/** Collapses bursts of live events into one silent refresh. */
function scheduleLiveRefresh() {
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  refreshTimer = globalThis.setTimeout(() => {
    refreshTimer = 0;
    if (editingSection.value !== '') {
      pendingLiveRefresh = true;
      return;
    }
    void load(true);
  }, LIVE_REFRESH_DELAY_MS);
}

// A section under edit is not overwritten from under the seller: the refresh
// waits for Salvar or Cancelar.
watch(liveEvent, (event) => {
  if (
    event?.reset ||
    [
      'inbox.order.changed',
      'inbox.conversation.changed',
      'inbox.contact.changed',
    ].includes(event?.type)
  ) {
    if (editingSection.value !== '') {
      pendingLiveRefresh = true;
      return;
    }
    scheduleLiveRefresh();
  }
});

onMounted(() => {
  globalThis.addEventListener('beforeunload', warnBeforeUnload);
  void load();
});
onBeforeUnmount(() => {
  viewDisposed = true;
  globalThis.removeEventListener('beforeunload', warnBeforeUnload);
  announceOrderGone();
  answerLeave?.(true);
  controller?.abort();
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
});
</script>

<template>
  <div class="page op-page" :data-mobile-action="mobileAction || undefined">
    <div v-if="loading" class="loading-state" role="status">
      Carregando pedido…
    </div>

    <section v-else-if="notFound" class="surface empty-list">
      <h1 ref="heading" tabindex="-1">Pedido não encontrado</h1>
      <p>Ele pode ter sido removido ou o endereço está errado.</p>
      <RouterLink class="button-link" to="/pedidos"
        >Voltar para Pedidos</RouterLink
      >
    </section>

    <section
      v-else-if="error && !order"
      class="surface empty-list"
      role="alert"
    >
      <h1 ref="heading" tabindex="-1">Pedido indisponível</h1>
      <p>{{ error }}</p>
      <button type="button" @click="retryInitialLoad">Tentar novamente</button>
    </section>

    <template v-else-if="order">
      <nav class="order-trail" aria-label="Rastro">
        <template v-if="fromClientId && order.contactId === fromClientId">
          <RouterLink :to="`/meus-clientes/${encodeURIComponent(fromClientId)}`"
            >← Meus clientes</RouterLink
          >
          <span aria-hidden="true">/</span>
        </template>
        <RouterLink to="/pedidos">← Pedidos</RouterLink>
        <span aria-hidden="true">/</span>
        <span>{{ order.number }}</span>
        <span v-if="fromConversationId" class="order-origin">
          aberto a partir da conversa de {{ customerName }}
        </span>
      </nav>

      <header class="op-head">
        <div class="op-head-text">
          <div class="op-head-title">
            <h1 ref="heading" tabindex="-1">Pedido {{ order.number }}</h1>
            <!-- LOJ-34: a site order is Confirmado, like any generated one. -->
            <span
              class="op-status"
              :data-status="order.cancelledAt ? 'cancelado' : order.status"
            >
              <OrderIcon
                :name="order.cancelledAt ? 'x' : isPending ? 'clock' : 'check'"
              />
              {{ statusLabel }}
            </span>
            <!-- ADR 028: the shop's number travels with the CRM number. -->
            <span v-if="isStore" class="badge" data-tone="info">{{
              order.storeNumber ? `Loja · ${order.storeNumber}` : 'Loja'
            }}</span>
            <span v-if="order.isTest" class="badge" data-tone="warning"
              >Teste</span
            >
            <span
              v-if="storeFichaPending(order)"
              class="badge"
              data-tone="warning"
              >Ficha ainda sem PDF</span
            >
          </div>
          <p v-if="isStore">{{ customerName }} — {{ orderContext }}</p>
          <p v-else>
            {{ customerName }} — {{ orderContext }} ·
            {{ fabLabel(order.fabCode) }}
          </p>
          <dl class="op-facts" aria-label="Fatos do pedido">
            <div>
              <dt>Entrega</dt>
              <dd class="op-num">{{ deliveryFact }}</dd>
            </div>
            <div>
              <dt>Peças</dt>
              <dd class="op-num">{{ order.totalPieces ?? '—' }}</dd>
            </div>
            <div>
              <dt>Valor</dt>
              <dd class="op-num">{{ valueFact }}</dd>
            </div>
          </dl>
        </div>
        <div class="op-head-actions">
          <RouterLink
            v-if="conversationLink"
            class="button-link quiet-link"
            :to="conversationLink"
            >Abrir conversa</RouterLink
          >
          <button
            v-if="order.receiptAvailable === true"
            type="button"
            :disabled="
              receiptPreparing ||
              pdfBusy ||
              pendingOrderCommands > 0 ||
              editingSection !== ''
            "
            :aria-describedby="
              editingSection !== '' ? 'order-receipt-editing' : undefined
            "
            @click="openReceipt"
          >
            {{ receiptPreparing ? 'Preparando recibo…' : 'Recibo do pedido' }}
          </button>
          <button
            type="button"
            class="op-print"
            :class="{ primary: canPrintCompact }"
            :disabled="isPending || pdfBusy"
            :aria-describedby="isPending ? 'order-print-reason' : undefined"
            @click="downloadPrimaryPdf"
          >
            <OrderIcon name="download" />{{
              pdfBusy ? 'Gerando PDF…' : primaryPdfLabel
            }}
          </button>
          <OrderMoreActions
            :can-cancel="canCancel"
            :cancel-disabled="editingSection !== ''"
            cancel-hint="Salve ou cancele a seção em edição antes de cancelar o pedido."
            :can-share="shareAvailable && !isPending && !isPhone"
            :share-disabled="pdfBusy"
            :can-download-detailed="canPrintCompact"
            :download-detailed-disabled="pdfBusy"
            @download-detailed="generatePdf()"
            @cancel="cancelAction?.open($event)"
            @share="generatePdf(true)"
          />
          <OrderWhatsAppPdfAction
            v-if="order.pdfWhatsAppAvailable === true"
            :order="order"
            :disabled="editingSection !== '' || pendingOrderCommands > 0"
          />
        </div>
      </header>

      <p v-if="isPending" id="order-print-reason" class="op-print-reason">
        {{ PRINT_LOCKED_REASON }}
      </p>
      <p v-if="error" role="alert" class="op-alert">{{ error }}</p>
      <p v-if="pdfError" role="alert" class="op-alert">{{ pdfError }}</p>
      <p
        v-if="order.receiptAvailable === true && editingSection !== ''"
        id="order-receipt-editing"
        class="op-hint"
      >
        Salve ou cancele a seção em edição antes de abrir o recibo.
      </p>
      <p v-if="receiptError" role="alert" class="op-alert">
        {{ receiptError }}
      </p>
      <button v-if="error" type="button" @click="load(true)">
        Tentar novamente
      </button>
      <p v-if="order.cancelledAt" class="op-readonly">
        Pedido cancelado. A edição e a geração estão bloqueadas.
      </p>
      <p v-else-if="olistLocked" class="op-readonly">
        Pedido protegido por uma operação Olist. A composição não pode ser
        editada, reaberta ou cancelada.
      </p>
      <p v-else-if="isStore" class="op-readonly">
        <OrderIcon name="lock" />
        Pedido da loja do site: travado, sem edição.
      </p>
      <p v-else-if="!canEdit" class="op-readonly">
        <OrderIcon name="lock" />
        Somente {{ order.seller?.name || 'o dono da conversa' }} ou um
        administrador edita este pedido.
      </p>
      <p v-else-if="!isPending" class="op-readonly">
        <OrderIcon name="lock" />
        Pedido confirmado. Para alterar, reabra o pedido.
      </p>

      <!-- LOJ-34: the same two columns as any confirmed order. -->
      <div v-if="isStore" class="op-layout">
        <aside class="op-rail" aria-label="Fechamento e pagamento">
          <OrderClosingSection ref="closingSection" :order="order" />
        </aside>
        <div class="op-main">
          <OrderStoreDetails :order="order" />
          <OrderStoreCorrection
            v-if="
              isAdmin &&
              canEdit &&
              !order.isTest &&
              [
                'bloquinho-22',
                'bloquinho-22-colorido',
                'bloquinho-22-completa',
              ].includes(order.ficha?.loja?.produto?.slug)
            "
            :order="order"
            @saved="order = $event"
          />
        </div>
      </div>

      <div
        v-if="!isStore"
        class="op-layout"
        @focusout="recheckGenerateError"
        @input="recheckGenerateError"
      >
        <!-- PED-RD-08: the rail comes first in the DOM, so on a narrow page the
             progress and the closing precede the ficha and focus follows the
             visual order; from 75rem grid areas move it to the right. -->
        <aside class="op-rail" aria-label="Gerar pedido">
          <OrderProgress v-if="showProgress" :order="order" />
          <OrderClosingSection ref="closingSection" :order="order" />
          <OrderBillingSummary @show="showBilling" />
        </aside>
        <!-- PFI-01: the order of the printed ficha, top to bottom.
             PED-RD-01: the chapters are one surface (op-ficha), told apart
             by dividers; only the item cards and the rail keep their own. -->
        <div class="op-main op-ficha">
          <OrderSummarySection :order="order" />
          <OrderMilestonesSection :order="order" />
          <OrderBillingSection
            :order="order"
            @state="billingState = $event"
            @changed="load(true)"
          />
          <OrderItemsSection :order="order" />
          <OrderArtworkSection :order="order" />
          <OrderObservationsSection :order="order" />
          <OrderShippingEstimate
            :order-id="order.id"
            :revision="order.version"
          />
          <OrderInfoStrips :order="order" />
        </div>
      </div>

      <OrderPriceBreakdown
        v-if="!order.ficha?.sizePricing && (isStore || order.confirmedAt)"
        :order="order"
        :can-edit="canEdit && (!isStore || isAdmin)"
        @changed="load(true)"
      />
      <OrderOlistSection
        v-if="olistEnabled || isAdmin"
        :order="order"
        :order-id="order.id"
        :revision="order.version"
        :cancelled="Boolean(order.cancelledAt)"
        :disabled="editingSection !== ''"
        @operation="olistOperation = $event"
      />
      <OrderCancelAction
        ref="cancelAction"
        :order="order"
        :can-cancel="canCancel"
        :disabled="editingSection !== ''"
        @cancelled="order = $event"
        @refresh="load(true)"
      />

      <div
        v-if="mobileAction"
        class="op-mobile-action"
        :data-step="mobileAction === 'step' || undefined"
        :data-error="
          (mobileAction === 'generate' && generateError !== '') || undefined
        "
      >
        <!-- PFI-16: never "Gerar pedido" while a step is missing. -->
        <template v-if="mobileAction === 'step' && nextStep">
          <p id="order-next-step-caption" class="op-mobile-caption">
            Passo {{ nextStepNumber }} de {{ steps.length }} para gerar
          </p>
          <button
            ref="footerStep"
            type="button"
            class="primary"
            aria-describedby="order-next-step-caption"
            @click="goToSection(nextStep.section)"
          >
            {{ nextStep.action }}
          </button>
        </template>
        <!-- PFI-19: the same dialog as the rail's; the focus comes back here. -->
        <template v-else-if="mobileAction === 'generate'">
          <!-- PED-01: the reason stays by the button that was pressed. -->
          <p
            v-if="generateError"
            id="footer-unsaved"
            role="alert"
            class="op-field-error"
          >
            {{ generateError }}
          </p>
          <button
            type="button"
            class="primary op-generate"
            :aria-busy="savingBeforeGenerate || undefined"
            :aria-disabled="savingBeforeGenerate || undefined"
            :aria-describedby="generateError ? 'footer-unsaved' : undefined"
            @click="closingSection?.generateFromFooter($event.currentTarget)"
          >
            <OrderIcon name="ficha" />{{
              savingBeforeGenerate ? 'Salvando alterações…' : 'Gerar pedido'
            }}
          </button>
        </template>
        <button
          v-else
          type="button"
          class="primary"
          :disabled="pdfBusy"
          @click="downloadPrimaryPdf"
        >
          <OrderIcon name="download" />{{
            pdfBusy ? 'Gerando PDF…' : primaryPdfLabel
          }}
        </button>
        <button
          v-if="mobileAction === 'pdf' && shareAvailable"
          type="button"
          :disabled="pdfBusy"
          aria-label="Compartilhar PDF"
          @click="generatePdf(true)"
        >
          Compartilhar
        </button>
      </div>
    </template>
    <!-- PED-04: only a failed save asks before leaving. -->
    <dialog
      v-if="leaveTitles"
      ref="leaveDialog"
      class="op-dialog op-leave-dialog"
      aria-modal="true"
      aria-labelledby="leave-title"
      aria-describedby="leave-description"
      @cancel.prevent="closeLeave(false)"
      @keydown.esc.stop
    >
      <h2 id="leave-title">Sair sem salvar?</h2>
      <p id="leave-description">
        Há alteração não salva em {{ leaveTitles }}. Se você sair agora, o que
        foi digitado se perde e o pedido fica como estava antes.
      </p>
      <div class="op-dialog-actions">
        <button ref="leaveStay" type="button" @click="closeLeave(false, true)">
          Ficar e corrigir
        </button>
        <button type="button" class="danger" @click="closeLeave(true)">
          Sair sem salvar
        </button>
      </div>
    </dialog>
    <OrderReceiptPreview
      ref="receiptPreview"
      :orders="order ? [order] : []"
      :fallback-focus="receiptFocusFallback"
    />
  </div>
</template>

<style scoped>
.op-status[data-status='cancelado'] {
  color: var(--status-error-text);
  background: var(--status-error-surface);
}
</style>
