<script setup>
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  toRaw,
  watch,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { brand } from '../brand/index.js';
import AppIcon from '../components/AppIcon.vue';
import ContactMonogram from '../components/ContactMonogram.vue';
import AppHint from '../components/AppHint.vue';
import FilterChip from '../components/FilterChip.vue';
import FilterSheet from '../components/FilterSheet.vue';
import AnchoredPopover from '../components/AnchoredPopover.vue';
import AssistantTakeoverContext from '../components/inbox/AssistantTakeoverContext.vue';
import AudioRecorder from '../components/inbox/AudioRecorder.vue';
import ConversationCard from '../components/inbox/ConversationCard.vue';
import ConversationHandoffSummary from '../components/inbox/ConversationHandoffSummary.vue';
import ConversationOrderAssistance from '../components/inbox/ConversationOrderAssistance.vue';
import ConversationOrderSummary from '../components/inbox/ConversationOrderSummary.vue';
import ConversationShippingQuote from '../components/inbox/ConversationShippingQuote.vue';
import ConversationBillingAction from '../components/inbox/ConversationBillingAction.vue';
import InboxTabs from '../components/inbox/InboxTabs.vue';
import InboxTurnStrip from '../components/inbox/InboxTurnStrip.vue';
import MediaMessage from '../components/inbox/MediaMessage.vue';
import MessageDeliveryNotice from '../components/inbox/MessageDeliveryNotice.vue';
import MessageTranscript from '../components/inbox/MessageTranscript.vue';
import { useConversationTitleFocus } from '../components/inbox/useConversationTitleFocus.js';
import { useInboxOutcome } from '../components/inbox/useInboxOutcome.js';
import { useInboxReminder } from '../components/inbox/useInboxReminder.js';
import { groupStarts } from '../components/inbox/message-groups.js';
import { unreadNoticeText } from '../lib/inbox-unread.js';
import { commandKey, request } from '../lib/api-client.js';
import {
  preferredSellerFirstName,
  preferredSellerLabel,
} from '../lib/assistant-context.js';
import {
  CHANNEL_LABELS,
  conversationLabel,
  conversationLine,
  dateTimeBR,
  formatPhoneNumber,
} from '../lib/format.js';
import { elapsedSince, orderStatusLabel } from '../lib/order-format.js';
import { conversationHandoffTitle } from '../lib/inbox-priority.js';
import { inboxReplySuggestion } from '../lib/inbox-reply-suggestion.js';
import {
  historyPosition,
  recallInbox,
  rememberInbox,
} from '../lib/inbox-return.js';
import { searchConversations } from '../lib/inbox-search.js';
import {
  INBOX_BUCKETS,
  LOSS_REASONS,
  conversationBadges,
  listMatchesBucket,
  LOSS_FORBIDDEN,
  inboxBucketsUrl,
  inboxListUrl,
  inboxStateFromRoute,
  turnCardTime,
  turnCommandError,
  splitBadges,
} from '../lib/inbox-turn.js';
import { reminderLabel } from '../lib/dashboard-actions.js';
import { openDialog } from '../lib/ui.js';

const ADMIN_CAPABILITY = 'COMMERCIAL_ADMIN';
const LIVE_REFRESH_DELAY_MS = 250;
/**
 * RFC 052: 72 h of silence, the end of a reminder and a stalled agent change a
 * conversation's tab without any event. The tabs and counts are read again.
 */
const PERIODIC_REFRESH_MS = 60_000;
const LIST_PAGE_SIZE = 100;
/**
 * RFC 052 (INBOX-VEZ-02): "Responsável" in the Filtros sheet applies to every
 * tab and to their counts. CONV-ACL-01: Todos is intersected with the
 * session visibility: own and unassigned conversations for a seller.
 */
const OWNER_SCOPES = Object.freeze([
  Object.freeze({ label: 'Todos', value: 'all' }),
  Object.freeze({ label: 'Minhas', value: 'mine' }),
  Object.freeze({ label: 'Sem dono', value: 'unassigned' }),
]);
/**
 * RFC 052: closed and archived conversations leave the tabs and are read as
 * a consultation; the archived list keeps PCX-05's behaviour.
 */
const CONSULT_OPTIONS = Object.freeze([
  Object.freeze({ label: 'Em andamento (abas)', value: 'open' }),
  Object.freeze({ label: 'Encerradas', value: 'closed' }),
  Object.freeze({ label: 'Arquivadas', value: 'archived' }),
]);
/** Per browser, never per account: only the choice, no customer data. */
const OWNER_STORAGE_KEY = 'crm.inbox.owner';
const LIST_TIME = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
});
const LIST_DAY = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
});
const LIST_DATE = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' });
/** "ao Pedido 01-CRM e ao Assunto sem pedido". */
const LIST_FORMAT = new Intl.ListFormat('pt-BR', { type: 'conjunction' });
const ARCHIVED_MESSAGE =
  'Conversa arquivada. Uma nova mensagem do cliente a exibirá novamente.';
/** Pixels from the bottom that still count as reading the latest message. */
const STICKY_THREAD_GAP_PX = 64;

const props = defineProps({
  /** `/inbox/:conversationId`: the conversation the address opens. */
  conversationId: { type: String, default: '' },
});
const router = useRouter();
const liveEvent = inject('liveEvent', ref(null));
const liveConnection = inject('liveConnection', ref('indisponível'));
const sessionUser = inject(
  'sessionUser',
  computed(() => ({})),
);
const notify = inject('notify', () => {});
/**
 * INBOX-RD-02: the "Mensagem nova" marks live in the shell (App.vue), per
 * browser. Without it (another host, a test) the marks simply never show.
 *
 * @type {{
 *   count: import('vue').ComputedRef<number>,
 *   isUnread: (conversationId: string) => boolean,
 *   observe: (conversations: any[], options?: {openId?: string|null}) => string[],
 *   markRead: (conversation: any) => void,
 *   announceArrival?: (arrived: string[]) => void,
 * } | null}
 */
const inboxUnread = inject('inboxUnread', null);

const heading = ref(null);
const searchInput = ref(null);
const conversationList = ref(null);
const listSummary = ref(null);
const replyInput = ref(null);
const conversationPane = ref(null);
const shippingQuote = ref(null);
const takeoverButton = ref(null);
const nameInput = ref(null);
const archiveConfirmationDialog = ref(null);
const closeConfirmationDialog = ref(null);
const closureOutcome = ref('concluido');
const acknowledgePending = ref(false);
const orderLink = ref(null);
const orderCreating = ref(false);
const orderCreateTrigger = ref(null);
const orderConfirmationDialog = ref(null);
const manualOrderError = ref('');
const manualOrderErrorNotice = ref(null);
const manualOrderConfirmation = ref(null);
const manualOrderTarget = ref('');
const orderSubjectsReady = ref(false);
let manualOrderController;
/** Reads whether this conversation creates by Subject before the dialog. */
let manualOrderOpenController;
/** Bumped when the order changed, so Detalhes › Pedido reads it again. */
const orderRevision = ref(0);
const conversationHeading = ref(null);
/** Titles of the pane without a conversation: waiting or refused, and failed. */
const paneTitle = ref(null);
const failedTitle = ref(null);
const thread = ref(null);
const moreToggle = ref(null);
const moreMenu = ref(null);
const contextToggle = ref(null);
const transferSelect = ref(null);
const moreOpen = ref(false);
const contextOpen = ref(false);
const contextDialog = ref(null);
const assistanceDetailsTarget = ref(null);
const conversationExpanded = ref(false);
const expandToggle = ref(null);
const contactDialog = ref(null);
const contextTab = ref('orders');
const subjectActionsOpen = ref(false);
const contactLoading = ref(false);
const contactError = ref('');
const contactDetail = ref(null);
const closeError = ref('');
let contactController;
const query = ref('');
// Painel and older links open the Inbox already filtered. RFC 052 maps them
// onto the tabs instead of breaking them: `?aba=` names a tab, `?fila=` the
// owner, `?situacao=` the old queues and `?responsavel=<userId>` one
// seller's conversations (PNL-06).
const route = useRoute();
/** @returns {string} */
function storedOwnerScope() {
  try {
    const value = globalThis.localStorage?.getItem(OWNER_STORAGE_KEY) ?? '';
    return OWNER_SCOPES.some((item) => item.value === value) ? value : 'all';
  } catch {
    return 'all';
  }
}
/** @param {string} value */
function rememberOwnerScope(value) {
  try {
    globalThis.localStorage?.setItem(OWNER_STORAGE_KEY, value);
  } catch {
    // Private mode or blocked storage: the choice lasts for this visit only.
  }
}
// UX-FUNC-01 / PCX-13 / COB-REV-01: drafts belong to a conversation and the
// current shell session, including a round trip to its order. The shell clears
// them on session changes; no browser storage holds customer message content.
/** @type {import('vue').Ref<Map<string, string>>} */
const replyDrafts = inject('inboxReplyDrafts', () => ref(new Map()), true);
// Back from an order the list is where it was left; see recallInbox.
const returning = recallInbox(toRaw(replyDrafts.value), {
  userId: sessionUser.value?.id ?? '',
  conversationId: props.conversationId,
  query: route.query,
});
// D1/D10 and the old links: see inboxStateFromRoute. No link writes the
// saved preference.
const initialState =
  returning?.state ?? inboxStateFromRoute(route.query, storedOwnerScope());
const bucket = ref(initialState.bucket);
const ownerScope = ref(initialState.ownerScope);
const orderReadyOnly = ref(initialState.orderReadyOnly);
const consult = ref(initialState.consult);
// PNL-06: the manager's "Ver conversas de <vendedor>" lists that person's
// conversations. It only applies while no owner scope is chosen.
const ownerFilter = ref(initialState.ownerFilter);
const filtersButton = ref(null);
const filterSheet = ref(null);
const filtersOpen = ref(false);
const draftOwnerScope = ref('all');
const draftOrderReady = ref(false);
const draftConsult = ref('open');
/**
 * One snapshot of the four tab totals, for the owner on screen; a failed
 * read hides the numbers rather than keeping stale ones.
 *
 * @type {import('vue').Ref<Record<string, number>>}
 */
const counts = ref({});
/**
 * The turn strip draws the reminder form and the two triggers; it exposes the
 * elements the focus goes back to (after a refusal, a closed form or dialog).
 * INBOX-VEZ-03: Sem retorno and Perdidos act inside the conversation.
 *
 * @type {import('vue').Ref<any>}
 */
const turnStrip = ref(null);
/**
 * P1-E: the conversation a Sem retorno / Perdidos command just moved to
 * another tab. It stays open (and selected) until the user opens another.
 */
let keepOpenId = '';
/** The last command was refused as out of date or not allowed (403/409). */
let lastCommandRefused = false;
/** P1-D: the API answered a tab without the turn contract (older server). */
const listUnsupported = ref(false);
/** The list summary is a live region only for reads the person asked for. */
const summaryAnnounces = ref(true);
const loading = ref(true);
const detailLoading = ref(false);
const busy = ref(false);
const mediaSending = ref(false);
/**
 * The text reply on its way: the conversation it belongs to, only until the
 * API answers. `busy` lasts until the conversation has its new version.
 */
const textSendingId = ref('');
/** The text was accepted and only the new version is missing. */
const textAccepted = ref(false);
let textTurn = 0;
/** The open conversation could not be read: "Tentar novamente" is offered. */
const failedId = ref('');
/**
 * The transfer in progress. A live event may take the access away before the
 * command answers, and that is the success of the transfer, not a denial.
 * @type {{id: string, denied: boolean}|null}
 */
let departure = null;
const error = ref('');
const listError = ref('');
const actionMessage = ref('');
const deliveryCheckingId = ref('');
const deliveryCheckNotice = ref('');
const deliveryCheckError = ref('');
const deliveryCheckFailedId = ref('');
const conversations = ref([]);
const totalCount = ref(0);
const nextCursor = ref('');
const loadingMore = ref(false);
const refreshingList = ref(false);
const moreError = ref('');
const moreNeedsRefresh = ref(false);
const activeId = ref('');
const detail = ref(null);
const subjectState = ref(emptySubjects());
const subjectError = ref('');
const subjectNotice = ref('');
const subjectBusy = ref(false);
const subjectHeading = ref(null);
const selectedSubjectOrderId = ref('');
const subjectOrderQuery = ref('');
const messageSubjectDrafts = ref({});
/**
 * CP-16/UXA-05: per message, the question opened to correct it, the
 * "Mais de um" choice, and the answer or error written in its own bubble.
 *
 * @type {import('vue').Ref<Record<string, boolean>>}
 */
const subjectCorrecting = ref({});
/** @type {import('vue').Ref<Record<string, boolean>>} */
const subjectManyOpen = ref({});
/** @type {import('vue').Ref<Record<string, string>>} */
const subjectAnswers = ref({});
/** @type {import('vue').Ref<Record<string, string>>} */
const subjectAnswerErrors = ref({});
const reply = computed({
  get: () => replyDrafts.value.get(activeId.value) ?? '',
  set(value) {
    if (!activeId.value) return;
    if (value) replyDrafts.value.set(activeId.value, value);
    else replyDrafts.value.delete(activeId.value);
  },
});

/** @type {import('vue').Ref<{conversationId:string,handoffId?:string,questions:{index:number,text:string}[]}|null>} */
const handoffReplyQuestions = ref(null);
const actedOnReplySuggestion = ref(new Map());
const replySuggestion = computed(() => {
  const conversation = active.value;
  if (
    !canReply.value ||
    !currentUserId.value ||
    !conversation?.assignedUser ||
    conversation.id !== activeId.value ||
    conversation.archivedAt ||
    conversation.lostOutcome ||
    personalReplyBlock.value === 'holder_only'
  )
    return null;
  const handoff = handoffReplyQuestions.value;
  const suggestion = inboxReplySuggestion(detail.value?.messages ?? [], {
    handoffQuestions:
      handoff?.conversationId === conversation.id &&
      handoff?.handoffId === conversation.handoff?.id
        ? handoff?.questions
        : [],
    handoffId: conversation.handoff?.id,
    multipleSubjects: subjectState.value.subjects.length > 1,
  });
  return actedOnReplySuggestion.value.get(conversation.id) === suggestion?.key
    ? null
    : suggestion;
});

/** @param {boolean} use */
async function reviewReplySuggestion(use) {
  const suggestion = replySuggestion.value;
  if (!suggestion || busy.value || mediaSending.value) return;
  if (use) {
    const next = reply.value.trim()
      ? `${reply.value}\n\n${suggestion.text}`
      : suggestion.text;
    if (next.length > 2000) {
      notify(
        'Reduza o rascunho para acrescentar a sugestão. O limite é de 2.000 caracteres.',
        {
          informational: true,
        },
      );
      return;
    }
    reply.value = next;
  }
  actedOnReplySuggestion.value.set(activeId.value, suggestion.key);
  await nextTick();
  replyInput.value?.focus();
}

/** T139: the seller reviews and sends; existing draft text is preserved. */
async function addShippingDraft(text) {
  if (!canReply.value) return;
  const next = reply.value.trim() ? `${reply.value}\n\n${text}` : text;
  if (next.length > 2000) {
    notify(
      'A resposta ultrapassa 2.000 caracteres. Reduza o rascunho antes de acrescentar o frete.',
      { informational: true },
    );
    return;
  }
  reply.value = next;
  await nextTick();
  replyInput.value?.focus();
}

/** @param {string} preview */
function messagePostalCodes(preview) {
  const found = new Set();
  const pattern =
    /(?<!\d)(?<!\d[./-])(\d{2})\.?(\d{3})-?(\d{3})(?!\d)(?![./-]\d)/gu;
  for (const match of String(preview ?? '').matchAll(pattern)) {
    const digits = `${match[1]}${match[2]}${match[3]}`;
    if (!/^0+$/u.test(digits)) found.add(digits);
  }
  return [...found].map((digits) => `${digits.slice(0, 5)}-${digits.slice(5)}`);
}
/** The CEPs a message offers to quote; none takes no room in the bubble. @param {any} message */
function quotablePostalCodes(message) {
  return canQuoteShipping.value && message.direction === 'inbound'
    ? messagePostalCodes(message.preview)
    : [];
}
const renaming = ref(false);
const draftName = ref('');
const renameBase = ref(null);
const renameConflict = ref(false);
const renameCurrentKnown = ref(false);
const renameTrigger = ref(null);
const transferring = ref(false);
const transferTarget = ref('');
const assignableUsers = ref([]);
// A02: the clock is read again on every load, so "parado há" does not freeze
// at whatever the first render happened to compute.
const now = ref(new Date());
let listController;
let appendController;
let listEpoch = 0;
let listDepth = returning?.depth ?? LIST_PAGE_SIZE;
/** A hidden list reads 0, so its place is kept from its own scroll events. */
let listScroll = returning?.scrollTop ?? 0;
let restoreScroll = Boolean(returning?.scrollTop);
let inboxPosition = historyPosition();
let listActor = sessionUser.value?.id ?? '';
/** @type {Promise<void>|undefined} */
let appendReading;
let countController;
let detailController;
let deliveryCheckController;
let subjectController;
/**
 * The conversation and Subjects reads in flight, which "Criar pedido" waits
 * for. A refresh of the open conversation aborts its Subjects read and reads
 * them again only after the conversation answers.
 * @type {Promise<void>|undefined}
 */
let conversationReading;
/** @type {Promise<void>|undefined} */
let subjectsReading;
const subjectCommandKeys = new Map();
/** "Separar como novo assunto" already created, while its link is retried. */
const separatedSubjects = new Map();
let refreshTimer = 0;
let waitingClockTimer;
let periodicTimer;
let lastPeriodicAt = 0;
let orderChangedLive = false;
let threadFollowsLatest = true;
let pendingAccessId = '';

// RFC 052: each tab's order is computed in SQL before the limit (longest wait
// in Responder, failures on top); the search only narrows it, in that order.
const filtered = computed(() =>
  searchConversations(conversations.value, query.value),
);
const visibleConversationLabel = computed(() => {
  const count = filtered.value.length;
  if (!query.value.trim() && totalCount.value > count)
    return `${count} de ${totalCount.value} conversas`;
  return `${count} ${count === 1 ? 'conversa' : 'conversas'}`;
});
const liveStatusMessage = computed(() => {
  if (liveConnection.value === 'conectado') return '';
  if (liveConnection.value === 'reconectando') {
    return 'Reconectando atualizações. Você pode consultar as conversas agora.';
  }
  if (liveConnection.value === 'conectando') {
    return 'Conectando atualizações automáticas.';
  }
  return 'Atualizações automáticas indisponíveis. Você pode consultar as conversas agora.';
});
const active = computed(() => detail.value?.conversation ?? null);
const commercialReplyRevision = computed(() => {
  const message = detail.value?.messages?.findLast(
    (/** @type {any} */ item) =>
      item.authorKind === 'human' &&
      ['sent', 'delivered', 'read'].includes(
        item.deliveryStatus ?? item.status,
      ),
  );
  return `${active.value?.version ?? ''}:${message?.id ?? ''}`;
});
watch(active, (conversation) => {
  if (!conversation) conversationExpanded.value = false;
});
const isTerminal = computed(() =>
  ['convertida_em_lead', 'sem_lead', 'encerrada'].includes(active.value?.state),
);
const currentUserId = computed(() => sessionUser.value?.id ?? '');
const isAdmin = computed(() =>
  (sessionUser.value?.capabilities ?? []).includes(ADMIN_CAPABILITY),
);
const visibilityHint = computed(() => {
  if (!isAdmin.value)
    return 'Você vê suas conversas e as sem responsável, incluindo as atendidas pela IA.';
  return sessionUser.value?.canReadAllPersonalWhatsApp === true
    ? 'Você pode consultar as conversas da linha geral e de todas as linhas pessoais.'
    : 'Você pode consultar as conversas da linha geral e do seu WhatsApp pessoal.';
});
const owner = computed(() => active.value?.assignedUser ?? null);
const ownedByMe = computed(
  () => !owner.value || owner.value.id === currentUserId.value,
);
/**
 * CONV-ACL-01: the API limits reading to own or unassigned conversations;
 * only an administrator may read or act across owners.
 */
const canAct = computed(
  () => !isTerminal.value && (ownedByMe.value || isAdmin.value),
);
const ownerLabel = computed(() => {
  if (!owner.value) return 'Sem responsável';
  if (owner.value.id === currentUserId.value) return 'Você';
  return (
    owner.value.name ??
    assignableUsers.value.find((user) => user.id === owner.value.id)?.name ??
    'Outro vendedor'
  );
});
const serviceLabel = computed(() => {
  if (!active.value) return '';
  if (isTerminal.value) return conversationLabel(active.value);
  if (pendingHandoff.value) return 'Aguardando vendedor';
  if (active.value.automationState === 'assistant')
    return `Com ${brand.assistant.reference}`;
  return owner.value
    ? `Em atendimento · ${ownerLabel.value}`
    : 'Sem responsável';
});
/** WAP-09: the open conversation's line (header and composer). */
const activeLine = computed(() => lineOf(active.value));
/**
 * WAP-09: beside the send button, by which WhatsApp a reply leaves. Only
 * while replying is possible; otherwise `#reply-help` says why not.
 */
const replyLineHint = computed(() =>
  replySendable.value ? (activeLine.value?.sendHint ?? '') : '',
);
/** WAP-11: the holder can keep drafting while the personal reply is blocked. */
const personalReplyBlock = computed(() => {
  const conversation = active.value;
  if (!conversation?.personalLine) return '';
  if (
    !currentUserId.value ||
    conversation.assignedUser?.id !== currentUserId.value
  )
    return 'holder_only';
  const status = conversation.personalReplyStatus;
  if (['reconnect', 'unavailable', 'send_disabled'].includes(status))
    return status;
  return conversation.personalLineUsable === false ? 'reconnect' : '';
});
/** `#reply-line` exists: the exit of a reply, or why it cannot leave. */
const showReplyLine = computed(() =>
  Boolean(replyLineHint.value || (canReply.value && personalReplyBlock.value)),
);
/** "Enviar resposta" may send, a draft aside. */
const replySendable = computed(
  () => canReply.value && !personalReplyBlock.value,
);
const transferOptions = computed(() =>
  assignableUsers.value.filter((user) => user.id !== currentUserId.value),
);
const canReply = computed(
  () =>
    canAct.value &&
    !pendingHandoff.value &&
    active.value?.automationState === 'human',
);
const canQuoteShipping = computed(
  () =>
    canReply.value &&
    sessionUser.value?.functionName === 'Vendedor' &&
    (owner.value?.id === currentUserId.value || isAdmin.value),
);
const pendingHandoff = computed(
  () => active.value?.handoff?.status === 'pending',
);
/**
 * INBOX-RD-05: the "Pedido" group of the composer (billing, shipping quote)
 * exists only for whoever may use one of its tools.
 */
const showOrderTools = computed(
  () => canQuoteShipping.value || (canReply.value && isAdmin.value),
);
/**
 * PCX-13: until a person has the conversation, taking it is the one thing to
 * do: "Assumir atendimento" is the header's primary, the reason bar says why
 * the conversation stopped, and the composer does not exist yet. Whoever
 * cannot act keeps the reply, unavailable, with the reason beside it.
 */
const needsTakeover = computed(
  () =>
    canAct.value &&
    (pendingHandoff.value || active.value?.automationState === 'assistant'),
);
/** PCX-03: why the conversation stopped, or who is still answering it. */
const takeoverReason = computed(() => {
  const conversation = active.value;
  if (!conversation) return { detail: '', title: '' };
  if (pendingHandoff.value) {
    const elapsed = elapsedSince(conversation.handoff.createdAt, now.value);
    // INBOX-HANDOFF-02: the seller the customer asked for, by first name;
    // any seller may still take it (the handoff has no owner).
    const asked = preferredSellerLabel(
      preferredSellerFirstName(conversation.handoff),
    );
    const waiting = `${
      elapsed
        ? `Esperando vendedor há ${elapsed}.`
        : 'Esperando um vendedor assumir.'
    }${asked ? ` ${asked}.` : ''}`;
    // UXA-03/CP-16: the agent's stop over which order a message is about
    // (`low_confidence` with a message to review) must not read as "Agente
    // sem confiança"; it says what the seller decides after taking. Any other
    // reason keeps its own words, even with a message still to review.
    if (
      conversation.handoff.reasonCode === 'low_confidence' &&
      subjectReviewIds.value.size
    ) {
      return {
        detail: `${waiting} Ao assumir, indique a qual pedido a mensagem se refere.`,
        title: 'O agente parou para não misturar pedidos.',
      };
    }
    return {
      detail:
        conversation.handoff.reasonCode === 'unsupported'
          ? `${waiting} A automação encaminhou esta conversa para atendimento humano. Consulte o registro no resumo da transferência.`
          : waiting,
      title: conversationHandoffTitle(conversation),
    };
  }
  const assistant = brand.assistant.reference;
  return {
    // ADR 015: once taken, the conversation never goes back to the bot.
    detail: `Ao assumir, a conversa fica com você e não volta para ${assistant}.`,
    title: `${assistant.charAt(0).toLocaleUpperCase('pt-BR')}${assistant.slice(1)} está atendendo.`,
  };
});
const canTransfer = computed(
  () =>
    canAct.value &&
    active.value?.personalLine !== true &&
    active.value?.automationState === 'human' &&
    Boolean(active.value?.assignedUser),
);
const canArchive = computed(
  () =>
    !isTerminal.value &&
    (isAdmin.value || owner.value?.id === currentUserId.value),
);
const canUnarchive = computed(
  () => canArchive.value && Boolean(active.value?.archivedAt),
);
const canClose = computed(
  () =>
    !isTerminal.value &&
    (isAdmin.value || owner.value?.id === currentUserId.value),
);
/** CP-10: includes pending orders linked only by a subject of this cycle. */
const hasPendingOrder = computed(
  () =>
    Boolean(active.value?.hasPendingOrder) ||
    active.value?.order?.status === 'pendente' ||
    subjectState.value.subjects.some(
      (subject) => subject.orderStatus === 'pendente',
    ),
);
const availableSubjectOrders = computed(() =>
  subjectState.value.orders.filter(
    (order) =>
      !subjectState.value.subjects.some(
        (subject) => subject.orderId === order.id,
      ),
  ),
);
/** CP-16: messages the agent stopped on, still without any order. */
const subjectReviewIds = computed(
  () => new Set(subjectState.value.needsSubjectMessageIds),
);
/**
 * CP-14/UXA-10: only whoever has the conversation says which order a message
 * is about, and only after taking it; an administrator also takes it first.
 * The API asks the same (a human seller, owner or COMMERCIAL_ADMIN), so the
 * question is never offered to someone it would refuse.
 */
const canAnswerSubjects = computed(
  () =>
    sessionUser.value?.functionName === 'Vendedor' &&
    canClose.value &&
    !needsTakeover.value,
);
/**
 * UXA-04: a general subject is not numbered by its place in the conversation;
 * "(2)" tells two of them apart only when there is more than one.
 */
const generalSubjectNumbers = computed(() => {
  const general = subjectState.value.subjects.filter(
    (subject) => !subject.orderId,
  );
  return new Map(
    general.length > 1
      ? general.map((subject, index) => [subject.id, index + 1])
      : [],
  );
});
/** PCX-08/PCL-10: creating the order follows the owner of the conversation. */
const canCreateOrder = computed(
  () => isAdmin.value || owner.value?.id === currentUserId.value,
);
/** IMG-06/08: only editable orders linked to this conversation are offered. */
const imageAttachmentOrders = computed(() => {
  if (!canCreateOrder.value || isTerminal.value) return [];
  const orders = new Map();
  if (active.value?.order?.status === 'pendente')
    orders.set(active.value.order.id, active.value.order);
  for (const subject of subjectState.value.subjects) {
    if (subject.orderId && subject.orderStatus === 'pendente') {
      orders.set(subject.orderId, {
        id: subject.orderId,
        number: subject.orderNumber,
      });
    }
  }
  return [...orders.values()];
});
/** PCX-10: the order the conversation has, as a link to its page. */
const headerOrder = computed(
  () => active.value?.reviewOrder ?? active.value?.order ?? null,
);
const orderPath = computed(() =>
  headerOrder.value
    ? `/pedidos/${encodeURIComponent(headerOrder.value.id)}?conversa=${encodeURIComponent(active.value.id)}`
    : '',
);
/**
 * Says where the link goes and keeps the visible words in order ("Pedido
 * 04-CRM", "Pendente"), so voice control finds it by what it shows.
 */
const orderLinkLabel = computed(() => {
  const order = headerOrder.value;
  if (!order) return undefined;
  const status = orderStatusLabel(order.status).toLocaleLowerCase('pt-BR');
  return `Abrir pedido ${order.number}, ${status}`;
});
/** PCL-11: never while the conversation already has a pending order. */
const canOfferOrder = computed(
  () =>
    canCreateOrder.value &&
    (active.value?.order?.status !== 'pendente' ||
      subjectState.value.subjects.length > 1),
);
/**
 * PCX-11/T126: keep order creation visible for every authorized conversation,
 * including administrators, assistant mode and an existing confirmed order.
 */
const createOrderInHeader = computed(
  () => canOfferOrder.value && !isTerminal.value,
);
const showArchived = computed(() => consult.value === 'archived');
/** RFC 052: the tabs answer "whose turn is it"; a consultation has none. */
const showBuckets = computed(() => consult.value === 'open');
const activeBucket = computed(
  () =>
    INBOX_BUCKETS.find((item) => item.value === bucket.value) ??
    INBOX_BUCKETS[0],
);
/**
 * PCX-14 / RFC 052: what narrows the tab is named, one removable chip each.
 * The tab itself is never a chip: the tablist already says it.
 */
const activeFilters = computed(() => {
  /** @type {Array<{key: 'person'|'scope'|'ready'|'consult', label: string}>} */
  const filters = [];
  if (ownerFilter.value) {
    const name = assignableUsers.value.find(
      (user) => user.id === ownerFilter.value,
    )?.name;
    filters.push({
      key: 'person',
      label: name ? `Conversas de ${name}` : 'Conversas do vendedor',
    });
  }
  const scope = OWNER_SCOPES.find((item) => item.value === ownerScope.value);
  if (scope && scope.value !== 'all')
    filters.push({ key: 'scope', label: scope.label });
  if (orderReadyOnly.value)
    filters.push({ key: 'ready', label: 'Pedido pronto' });
  const consultation = CONSULT_OPTIONS.find(
    (item) => item.value === consult.value,
  );
  if (consultation && consultation.value !== 'open')
    filters.push({ key: 'consult', label: consultation.label });
  return filters;
});
const filteredByChoice = computed(() => activeFilters.value.length > 0);
/** The list the search looked into, by the name on screen. */
const searchedList = computed(() =>
  showBuckets.value
    ? activeBucket.value.name
    : (CONSULT_OPTIONS.find((item) => item.value === consult.value)?.label ??
      ''),
);
/** The other tabs: only this one is loaded, so none is said to have a match. */
const otherBuckets = computed(() =>
  INBOX_BUCKETS.filter(
    (item) => !showBuckets.value || item.value !== bucket.value,
  ),
);
// INBOX-VEZ-03 (RFC 052): Lembrar depois, Marcar perdido and Corrigir perda
// act inside the conversation. The commands, dialogs, version checks and the
// focus afterwards live in the composables; `runCommand` stays here, shared
// with the other commands of the pane.
const { focusConversationTitle } = useConversationTitleFocus({
  activeId,
  conversationHeading,
});
const {
  snoozeOpen,
  reminderAt,
  reminderError,
  reminderBounds,
  silentNotice,
  toggleSnooze,
  closeSnooze,
  saveReminder,
} = useInboxReminder({
  active,
  activeId,
  busy,
  error,
  isTerminal,
  now,
  turnStrip,
  runCommand,
  focusConversationTitle,
});
const {
  lostDialog,
  reopenDialog,
  lostReason,
  lostNote,
  lostError,
  reopenError,
  outcomeBlockedReason,
  lossBlockedReason,
  canMarkLost,
  canReopenLoss,
  lostNotice,
  clearLostDialogState,
  clearReopenDialogState,
  openLostDialog,
  confirmLost,
  openReopenDialog,
  confirmReopen,
} = useInboxOutcome({
  active,
  activeId,
  busy,
  error,
  isTerminal,
  owner,
  currentUserId,
  isAdmin,
  hasPendingOrder,
  now,
  turnStrip,
  runCommand,
  wasCommandRefused: () => lastCommandRefused,
  focusConversationTitle,
  listWhen,
  timeOfDay: (date) => LIST_TIME.format(date),
});
const canArchiveActive = computed(
  () => canArchive.value && !active.value?.archivedAt,
);
/** "Mais" holds what the header does not show, and only when there is any. */
const hasMoreActions = computed(
  () =>
    canClose.value ||
    canTransfer.value ||
    canArchiveActive.value ||
    canUnarchive.value,
);
const canSendReply = computed(
  () =>
    replySendable.value &&
    !busy.value &&
    !mediaSending.value &&
    Boolean(reply.value.trim()),
);
/**
 * Mobile first (ADR 035): on a phone the header keeps the order link,
 * "Criar pedido" when it is due and "Mais"; everything else goes to the
 * "Mais" sheet. The one primary is "Assumir atendimento" in the header until
 * a person has the conversation, then "Enviar resposta" in the composer
 * (PCX-13).
 */
const phoneQuery = globalThis.matchMedia?.('(max-width: 768px)');
const isPhone = ref(phoneQuery?.matches ?? false);
watch(isPhone, async (phone) => {
  if (!phone) return;
  conversationExpanded.value = false;
  if (filtersOpen.value && props.conversationId) {
    /** @type {any} */ (filterSheet.value)?.close();
    await nextTick();
    conversationHeading.value?.focus();
  }
});
/** @param {MediaQueryListEvent} event */
function phoneChanged(event) {
  isPhone.value = event.matches;
  moreOpen.value = false;
}
/** A touch keyboard keeps Enter for a new line (see replyKeydown). */
const touchInput =
  globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
/** The open conversation is the one whose reply is on its way. */
const sendingHere = computed(
  () => Boolean(textSendingId.value) && textSendingId.value === activeId.value,
);
/** The address names a conversation still to be read, or leaving the screen. */
const awaitingAddress = computed(
  () =>
    Boolean(props.conversationId) &&
    (loading.value || busy.value) &&
    !error.value,
);
/** Who the waiting pane is about, when the list already knows. */
const pendingTitle = computed(() => {
  if (error.value && !failedId.value) return 'Conversa indisponível';
  return (
    conversations.value.find((item) => item.id === props.conversationId)
      ?.contact.label ?? 'Conversa'
  );
});
const workspaceView = computed(() =>
  props.conversationId ? 'conversation' : 'list',
);

/**
 * The list reads the time of today's conversations, the day of this year's
 * and the full date of older ones; the exact moment stays in the tooltip.
 *
 * @param {unknown} value
 */
function listWhen(value) {
  const date = new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) return '';
  const today = now.value;
  if (date.toDateString() === today.toDateString()) {
    return LIST_TIME.format(date);
  }
  return date.getFullYear() === today.getFullYear()
    ? LIST_DAY.format(date)
    : LIST_DATE.format(date);
}

/**
 * A message always shows its time; the day joins it once it is not today.
 *
 * @param {unknown} value
 */
function messageWhen(value) {
  const date = new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) return '';
  const time = LIST_TIME.format(date);
  return date.toDateString() === now.value.toDateString()
    ? time
    : `${listWhen(value)}, ${time}`;
}

/** The screen's current scope, as the list and totals URLs read it. */
function queryState() {
  return {
    bucket: bucket.value,
    consult: consult.value,
    ownerScope: ownerScope.value,
    orderReadyOnly: orderReadyOnly.value,
    ownerFilter: ownerFilter.value,
  };
}

/**
 * RFC 052: the list's URL for the current scope (see inboxListUrl).
 *
 * @param {number} [limit]
 * @param {string} [cursor] opaque cursor returned by the same official scope
 */
function listUrl(limit = LIST_PAGE_SIZE, cursor = '') {
  return inboxListUrl(queryState(), limit, cursor);
}

/** The four totals of the same owner scope, in one snapshot. */
function bucketsUrl() {
  return inboxBucketsUrl(queryState());
}

/**
 * Choosing a tab keeps the open conversation and its draft. A click, Enter
 * or Space takes the focus to the list's summary, which announces the new
 * total; the arrows keep it on the tabs.
 *
 * @param {string} value @param {boolean} [focusList]
 */
async function selectBucket(value, focusList = true) {
  bucket.value = value;
  if (!focusList) return;
  await nextTick();
  listSummary.value?.focus({ preventScroll: true });
}

/** The same term in another tab, leaving a consultation if there is one. @param {string} value */
async function searchInBucket(value) {
  consult.value = 'open';
  await selectBucket(value);
}

/** PCX-18: filters are a draft until the sheet's explicit apply action. @param {Event} event */
function openFilters(event) {
  draftOwnerScope.value = ownerScope.value;
  draftOrderReady.value = orderReadyOnly.value;
  draftConsult.value = consult.value;
  filtersOpen.value = true;
  /** @type {any} */ (filterSheet.value)?.open(
    /** @type {HTMLElement} */ (event.currentTarget),
  );
}

function applySheetFilters() {
  // An owner scope chosen in the sheet replaces one person's conversations.
  if (draftOwnerScope.value !== 'all') ownerFilter.value = '';
  // D1: a link may open the sheet on "Todos" over a saved "Minhas"; applying
  // another filter must not rewrite the preference unless the person changed it.
  if (draftOwnerScope.value !== ownerScope.value)
    rememberOwnerScope(draftOwnerScope.value);
  ownerScope.value = draftOwnerScope.value;
  // "Só pedidos prontos" narrows the tabs; a consultation has none.
  orderReadyOnly.value =
    draftConsult.value === 'open' ? draftOrderReady.value : false;
  consult.value = draftConsult.value;
}

function clearSheetDraft() {
  draftOwnerScope.value = 'all';
  draftOrderReady.value = false;
  draftConsult.value = 'open';
}

async function toggleConversationWidth() {
  conversationExpanded.value = !conversationExpanded.value;
  await anchorThread();
}

/**
 * PCX-14: removes one filter of the summary. The focus stays in the summary
 * while it has a filter left, and goes to "Filtros" once it is gone.
 *
 * @param {'person'|'scope'|'ready'|'consult'} key
 */
async function removeFilter(key) {
  if (key === 'person') ownerFilter.value = '';
  else if (key === 'scope') {
    ownerScope.value = 'all';
    rememberOwnerScope('all');
  } else if (key === 'ready') orderReadyOnly.value = false;
  else consult.value = 'open';
  await nextTick();
  focusAfterFilterChange();
}

/** Back to the tabs for everyone; the focus lands on "Filtros". */
async function clearFilters() {
  ownerFilter.value = '';
  if (ownerScope.value !== 'all') rememberOwnerScope('all');
  ownerScope.value = 'all';
  orderReadyOnly.value = false;
  consult.value = 'open';
  await nextTick();
  focusAfterFilterChange();
}

function focusAfterFilterChange() {
  const next = /** @type {HTMLElement|null} */ (
    globalThis.document.querySelector('.inbox-active-filter button')
  );
  (next ?? /** @type {HTMLElement|null} */ (filtersButton.value))?.focus();
}

/**
 * RFC 052, line 1 of the card (the rules live in turnCardTime).
 *
 * @param {Record<string, any>} conversation
 */
function cardTime(conversation) {
  return turnCardTime(conversation, {
    showBuckets: showBuckets.value,
    now: now.value,
    formatWhen: listWhen,
    formatDateTime: dateTimeBR,
    assistantReference: brand.assistant.reference,
  });
}

/** Time and seals of each visible row, computed once per change. */
const rowCards = computed(() =>
  filtered.value.map((conversation) => ({
    conversation,
    time: cardTime(conversation),
    badges: cardBadges(conversation),
    line: lineOf(conversation)?.badge ?? '',
  })),
);

/** WAP-09: the WhatsApp of a conversation, in the words of this reader. @param {Record<string, any>|null|undefined} conversation */
function lineOf(conversation) {
  return conversationLine(conversation, {
    actorId: currentUserId.value,
    holderName: assignableUsers.value.find(
      (user) => user.id === conversation?.assignedUser?.id,
    )?.name,
  });
}

/** Two seals on the card, the rest counted and read in full. @param {Record<string, any>} conversation */
function cardBadges(conversation) {
  const all = conversationBadges(conversation, {
    actorId: currentUserId.value,
    bucket: showBuckets.value ? conversation.bucket : undefined,
    ownerName: assignableUsers.value.find(
      (user) => user.id === conversation.assignedUser?.id,
    )?.name,
    reminderLabel,
    isUnread: inboxUnread
      ? (/** @type {string} */ id) => inboxUnread.isUnread(id)
      : undefined,
  });
  const { shown, hidden } = splitBadges(all);
  return { visible: shown, hidden };
}

/**
 * INBOX-RD-02: the conversation on screen, which a new message never marks.
 * Two panes show the selected one; a phone shows only the one opened by its
 * address, even while the list keeps a selection behind it.
 */
const readingId = computed(() =>
  isPhone.value ? props.conversationId : activeId.value,
);
/** Marked cards whose position left the list's scrolled area. */
const unreadOutOfView = ref(false);
/** "Ver mensagens novas" waits for the Responder list before it focuses. */
let unreadFocusPending = false;
/**
 * The notice above the list, only while a mark is out of sight: another tab
 * or a consultation (the shell counts Responder there), a search that hides a
 * marked card, or a marked card scrolled away. Not a live region: the arrival
 * is announced once, by the shell's status region.
 */
const unreadNotice = computed(() => {
  const count = inboxUnread?.count.value ?? 0;
  if (!count) return '';
  const elsewhere = !showBuckets.value || bucket.value !== 'respond';
  if (elsewhere) return unreadNoticeText(count);
  const shown = new Set(filtered.value.map((item) => item.id));
  const hiddenBySearch = conversations.value.some(
    (item) => inboxUnread?.isUnread(item.id) && !shown.has(item.id),
  );
  return hiddenBySearch || unreadOutOfView.value ? unreadNoticeText(count) : '';
});

function listScrolled() {
  listScroll = conversationList.value?.scrollTop ?? 0;
  measureUnreadView();
}

/** Once, when the rows are there and the list is on screen (phone). */
function restoreListScroll() {
  const list = conversationList.value;
  if (!restoreScroll || !list?.clientHeight || !conversations.value.length)
    return;
  restoreScroll = false;
  list.scrollTop = listScroll;
}

/** Whether a marked card sits outside the list's visible area. */
function measureUnreadView() {
  const list = conversationList.value;
  if (!(list instanceof HTMLElement) || !inboxUnread) {
    unreadOutOfView.value = false;
    return;
  }
  const frame = list.getBoundingClientRect();
  unreadOutOfView.value = Array.from(
    list.querySelectorAll('.conversation-row[data-unread="true"]'),
  ).some((row) => {
    const box = row.getBoundingClientRect();
    return box.bottom <= frame.top || box.top >= frame.bottom;
  });
}

/**
 * The list just read from the server: what arrived since the last read gets
 * its mark (never the conversation being read), announced once by the shell.
 *
 * @param {any[]} items
 */
function observeUnread(items) {
  if (!inboxUnread) return;
  const arrived = inboxUnread.observe(items, {
    openId: readingId.value || null,
  });
  inboxUnread.announceArrival?.(arrived);
}

/**
 * A conversation the person opened (its address, from a card or a link) is
 * read: its mark goes, and its latest customer message is the one this
 * browser knows. The first card a wide screen selects by itself keeps its
 * mark until it is opened, so "Ver mensagens novas" still finds it.
 *
 * @param {{conversation?: Record<string, any>, messages?: any[]}} data
 */
function markReadingRead(data) {
  const conversation = data?.conversation;
  if (!inboxUnread || !conversation?.id) return;
  if (conversation.id !== props.conversationId) return;
  const messages = Array.isArray(data.messages) ? data.messages : [];
  const last = messages.at(-1) ?? conversation.lastMessage ?? null;
  inboxUnread.markRead({
    id: conversation.id,
    lastMessage: last ? { id: last.id, direction: last.direction } : null,
  });
}

/**
 * "Ver mensagens novas": Responder, without the search, from the top, with
 * the focus on the first marked card. A consultation goes back to the tabs.
 */
async function showUnread() {
  query.value = '';
  const switching = !showBuckets.value || bucket.value !== 'respond';
  if (switching) {
    unreadFocusPending = true;
    if (!showBuckets.value) consult.value = 'open';
    bucket.value = 'respond';
    return;
  }
  await focusFirstUnread();
}

async function focusFirstUnread() {
  unreadFocusPending = false;
  await nextTick();
  const list = conversationList.value;
  if (list instanceof HTMLElement) list.scrollTop = 0;
  const row = /** @type {HTMLElement|null} */ (
    list?.querySelector('.conversation-row[data-unread="true"]') ?? null
  );
  (row ?? listSummary.value)?.focus({ preventScroll: true });
  measureUnreadView();
}

/** Phones show one pane at a time: the list or the open conversation. */
function isSinglePane() {
  return globalThis.matchMedia?.('(max-width: 768px)').matches ?? false;
}

/** @param {boolean} [open] */
async function toggleContext(open = !contextOpen.value) {
  contextOpen.value = open;
  await nextTick();
  const dialog = contextDialog.value;
  if (!(dialog instanceof HTMLDialogElement)) return;
  if (open && !dialog.open)
    openDialog(dialog, contextToggle.value ?? moreToggle.value);
  else if (!open) dialog.close();
}

/** Contact data is fetched only on deliberate opening and never persisted. */
async function loadContactDetails() {
  const id = active.value?.contact.id;
  if (!id) return;
  contactController?.abort();
  const controller = new AbortController();
  contactController = controller;
  contactLoading.value = true;
  contactError.value = '';
  try {
    const response = await request(
      `/api/v1/contacts/${encodeURIComponent(id)}`,
      { signal: controller.signal },
    );
    if (controller === contactController && active.value?.contact.id === id)
      contactDetail.value = response.data.contact;
  } catch (cause) {
    if (
      controller === contactController &&
      [403, 404].includes(Number(cause?.status))
    ) {
      conversationDenied(activeId.value);
    } else if (controller === contactController && cause?.name !== 'AbortError')
      contactError.value =
        'Não foi possível carregar os dados completos do contato.';
  } finally {
    if (controller === contactController) contactLoading.value = false;
  }
}

/** @param {MouseEvent} event */
function openContact(event) {
  if (!contactDialog.value || !(event.currentTarget instanceof HTMLElement))
    return;
  contactDetail.value = null;
  openDialog(contactDialog.value, event.currentTarget);
  void loadContactDetails();
}

/** @param {MouseEvent} event */
function closeDrawerOnBackdrop(event) {
  const dialog = event.currentTarget;
  if (!(dialog instanceof HTMLDialogElement) || event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  )
    dialog.close();
}

/** @param {string} id */
async function openConversation(id) {
  if (!id) return;
  if (id === props.conversationId) {
    if (isSinglePane()) conversationHeading.value?.focus();
    return;
  }
  await router.push(`/inbox/${encodeURIComponent(id)}`);
}

async function toggleMore() {
  moreOpen.value = !moreOpen.value;
  if (!moreOpen.value) return;
  await nextTick();
  /** @type {HTMLElement|null} */ (
    moreMenu.value?.querySelector('button:not(:disabled)')
  )?.focus();
}

/** @param {boolean} [restoreFocus] */
function closeMore(restoreFocus = false) {
  if (!moreOpen.value) return;
  moreOpen.value = false;
  if (restoreFocus) moreToggle.value?.focus();
}

/**
 * Enter sends and Shift+Enter breaks the line, as in the chat apps the team
 * already uses. On a touch keyboard Enter keeps writing a new line, and an
 * IME composition is never cut short.
 *
 * @param {KeyboardEvent} event
 */
function replyKeydown(event) {
  if (
    event.key !== 'Enter' ||
    event.shiftKey ||
    event.altKey ||
    event.isComposing ||
    touchInput
  ) {
    return;
  }
  event.preventDefault();
  if (canSendReply.value) void sendReply();
}

function threadScrolled() {
  const element = thread.value;
  if (!(element instanceof HTMLElement)) return;
  threadFollowsLatest =
    element.scrollHeight - element.scrollTop - element.clientHeight <
    STICKY_THREAD_GAP_PX;
}

/**
 * The visible height of the history changes whenever the composer grows (a
 * recording status line, an attachment under review, the unavailable-reason
 * notice, a virtual keyboard). No scroll event fires for that, so the reader
 * who was at the end would be left with the last message behind the composer.
 * One observer per history element re-pins it, and only while the reader was
 * following the latest message.
 *
 * @type {ResizeObserver | undefined}
 */
let threadResizeObserver;
watch(
  thread,
  (element) => {
    threadResizeObserver?.disconnect();
    threadResizeObserver = undefined;
    if (
      !(element instanceof HTMLElement) ||
      typeof globalThis.ResizeObserver !== 'function'
    ) {
      return;
    }
    threadResizeObserver = new globalThis.ResizeObserver(() => {
      if (threadFollowsLatest) element.scrollTop = element.scrollHeight;
    });
    threadResizeObserver.observe(element);
  },
  { flush: 'post' },
);

/** Whoever sends goes back to the end, where their message shows up. */
function followOwnMessage() {
  threadFollowsLatest = true;
  void anchorThread();
}

/**
 * The history opens on the latest message and follows new ones, unless the
 * reader scrolled up to read something older.
 */
async function anchorThread() {
  if (!threadFollowsLatest) return;
  await nextTick();
  const element = thread.value;
  if (element instanceof HTMLElement) element.scrollTop = element.scrollHeight;
}

async function archiveConversation() {
  const conversationId = active.value?.id;
  const archived = await runCommand(
    'archive',
    {
      expectedVersion: active.value.version,
      reason: 'Conversa arquivada na Caixa de Entrada',
    },
    ARCHIVED_MESSAGE,
  );
  if (!archived) return;
  // The archived conversation leaves the list; the next one takes its place.
  await leaveForList(conversationId, ARCHIVED_MESSAGE);
}

/**
 * The person's own command took the conversation off this screen: says it
 * where it is seen on any size and puts the focus on the list. Someone who
 * already moved to another conversation only reads the outcome.
 *
 * @param {string} conversationId @param {string} message
 */
async function leaveForList(conversationId, message) {
  notify(message);
  actionMessage.value = '';
  if (props.conversationId && props.conversationId !== conversationId) return;
  if (props.conversationId) await router.replace('/inbox');
  conversationExpanded.value = false;
  await nextTick();
  listSummary.value?.focus({ preventScroll: true });
}

async function unarchiveConversation() {
  const restored = await runCommand(
    'unarchive',
    {
      expectedVersion: active.value.version,
      reason: 'Conversa desarquivada na Caixa de Entrada',
    },
    'Conversa desarquivada e restaurada à Caixa de Entrada.',
  );
  if (restored && showArchived.value) consult.value = 'open';
}

/**
 * PCL-10/PCX-11: the pending order is created from the pré-ficha the
 * conversation already holds. It rides the conversation version on screen,
 * so a create typed over a stale view loses to a 409 instead of racing the
 * winner. On success the header shows the order link and focus moves to it.
 */
async function orderSuggestedCreated(order) {
  if (!order?.id) return;
  orderRevision.value += 1;
  notify(`Pedido ${order.number} criado.`);
}

async function revealOrderEvidence(messageId) {
  if (contextOpen.value) await toggleContext(false);
  const message = Array.from(
    thread.value?.querySelectorAll('[data-message-id]') ?? [],
  ).find((element) => element.getAttribute('data-message-id') === messageId);
  if (!message) return;
  message.scrollIntoView({ block: 'center', behavior: 'auto' });
  message.focus({ preventScroll: true });
}

async function createOrder() {
  const conversation = active.value;
  if (
    !conversation ||
    orderCreating.value ||
    busy.value ||
    isTerminal.value ||
    !canOfferOrder.value
  )
    return;
  // The Subjects are read right after the conversation (and again after each
  // refresh of it): a create pressed meanwhile waits for those reads instead
  // of being refused. The checks after the order read below run again.
  while (
    !orderSubjectsReady.value &&
    (conversationReading || subjectsReading)
  ) {
    await Promise.allSettled([conversationReading, subjectsReading]);
    if (active.value?.id !== conversation.id) return;
  }
  if (!orderSubjectsReady.value) {
    actionMessage.value =
      'Aguarde a leitura dos assuntos ou atualize a conversa antes de criar o pedido.';
    return;
  }
  const dialog = orderConfirmationDialog.value;
  const trigger = orderCreateTrigger.value;
  closeMore();
  if (
    !(dialog instanceof HTMLDialogElement) ||
    !(trigger instanceof HTMLElement)
  )
    return;
  if (manualOrderOpenController) return;
  manualOrderError.value = '';
  // WAP-E11: a Subject is asked for only when the server says this
  // conversation's responsible seller creates by Subject now. Any other
  // answer keeps the general line's legacy creation; the POST decides again.
  const opening = new AbortController();
  manualOrderOpenController = opening;
  let targeted = false;
  try {
    const response = await request(
      `/api/v1/conversations/${encodeURIComponent(conversation.id)}/order`,
      { signal: opening.signal },
    );
    targeted = response.data?.subjectCreationAvailable === true;
  } catch (cause) {
    // Several pending targets: only an explicit Subject can resolve it.
    targeted = /** @type {any} */ (cause)?.code === 'ORDER_TARGET_REQUIRED';
  } finally {
    if (manualOrderOpenController === opening)
      manualOrderOpenController = undefined;
  }
  if (
    opening.signal.aborted ||
    active.value?.id !== conversation.id ||
    active.value?.version !== conversation.version ||
    manualOrderConfirmation.value ||
    orderCreating.value ||
    busy.value ||
    isTerminal.value ||
    !canOfferOrder.value
  )
    return;
  const targets = targeted
    ? subjectState.value.subjects
        .filter(
          (subject) => !subject.orderId || subject.orderStatus === 'pendente',
        )
        .map((subject) => ({
          id: subject.id,
          version: subject.version,
          label: subjectLabel(subject),
        }))
    : [];
  manualOrderTarget.value = targets.length === 1 ? targets[0].id : '';
  manualOrderConfirmation.value = {
    conversationId: conversation.id,
    contactId: conversation.contact?.id,
    expectedVersion: conversation.version,
    idempotencyKey: commandKey(),
    targets,
    targeted,
    subjectCount: subjectState.value.subjects.length,
  };
  const confirmation = manualOrderConfirmation.value;
  await nextTick();
  if (manualOrderConfirmation.value !== confirmation) return;
  openDialog(dialog, trigger);
}

async function confirmManualOrder() {
  const confirmation = manualOrderConfirmation.value;
  if (
    !confirmation ||
    confirmation.conversationId !== active.value?.id ||
    confirmation.contactId !== active.value?.contact?.id ||
    confirmation.expectedVersion !== active.value?.version ||
    !canOfferOrder.value ||
    isTerminal.value ||
    orderCreating.value ||
    busy.value
  )
    return;
  const conversationId = confirmation.conversationId;
  const target = confirmation.targets.find(
    (item) => item.id === manualOrderTarget.value,
  );
  if (confirmation.targeted && confirmation.subjectCount > 0 && !target) {
    manualOrderError.value = 'Selecione o assunto desta compra.';
    await nextTick();
    manualOrderErrorNotice.value?.focus();
    return;
  }
  const controller = new AbortController();
  manualOrderController = controller;
  orderCreating.value = true;
  manualOrderError.value = '';
  actionMessage.value = '';
  let created = null;
  try {
    const response = await request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/orders`,
      {
        body: {
          expectedVersion: confirmation.expectedVersion,
          ...(target
            ? { subjectId: target.id, expectedSubjectVersion: target.version }
            : {}),
        },
        idempotencyKey: confirmation.idempotencyKey,
        method: 'POST',
        signal: controller.signal,
      },
    );
    if (
      manualOrderConfirmation.value !== confirmation ||
      activeId.value !== conversationId
    )
      return;
    created = response.data.order ?? null;
    if (created) created = { ...created, created: response.status === 201 };
  } catch (cause) {
    if (
      manualOrderConfirmation.value !== confirmation ||
      activeId.value !== conversationId
    )
      return;
    manualOrderError.value =
      /** @type {any} */ (cause)?.status === 409
        ? 'A conversa mudou. Cancele esta confirmação, confira a intenção do cliente e abra a criação novamente.'
        : describeError(cause);
    if (/** @type {any} */ (cause)?.status === 409) await refreshInbox(true);
    await nextTick();
    manualOrderErrorNotice.value?.focus();
  } finally {
    if (manualOrderController === controller) {
      manualOrderController = undefined;
      orderCreating.value = false;
    }
  }
  if (created) {
    orderConfirmationDialog.value?.close();
    if (activeId.value === conversationId && detail.value) {
      // Keep the conversation projection current until navigation finishes.
      detail.value.conversation.order = {
        id: created.id,
        number: created.number,
        status: created.status,
      };
    }
    notify(
      `Pedido ${created.number} ${created.created ? 'criado' : 'aberto'}.`,
    );
    orderRevision.value += 1;
    await router.push(
      `/pedidos/${encodeURIComponent(created.id)}?conversa=${encodeURIComponent(conversationId)}`,
    );
  }
}

function cancelManualOrder() {
  manualOrderOpenController?.abort();
  manualOrderOpenController = undefined;
  manualOrderController?.abort();
  manualOrderController = undefined;
  orderCreating.value = false;
  manualOrderConfirmation.value = null;
  manualOrderTarget.value = '';
  if (orderConfirmationDialog.value?.open)
    orderConfirmationDialog.value.close();
}

watch(
  () => [
    active.value,
    canOfferOrder.value,
    isTerminal.value,
    subjectState.value,
    sessionUser.value,
  ],
  () => {
    const confirmation = manualOrderConfirmation.value;
    if (!confirmation) return;
    const conversation = active.value;
    const subjects = subjectState.value.subjects;
    const changed =
      conversation?.id !== confirmation.conversationId ||
      conversation?.contact?.id !== confirmation.contactId ||
      conversation?.version !== confirmation.expectedVersion ||
      !canOfferOrder.value ||
      isTerminal.value ||
      subjects.length !== confirmation.subjectCount ||
      confirmation.targets.some((target) => {
        const current = subjects.find((subject) => subject.id === target.id);
        return (
          !current ||
          current.version !== target.version ||
          (current.orderId && current.orderStatus !== 'pendente')
        );
      });
    if (changed) {
      cancelManualOrder();
      actionMessage.value =
        'A conversa ou o assunto mudou. Confira os dados antes de criar o pedido.';
    }
  },
  { flush: 'sync' },
);

/** Asked from "Mais", so the dialog hands focus back to that button. */
function requestArchiveConfirmation() {
  const dialog = archiveConfirmationDialog.value;
  const trigger = moreToggle.value;
  closeMore();
  if (
    !(dialog instanceof HTMLDialogElement) ||
    !(trigger instanceof HTMLElement)
  ) {
    return;
  }
  openDialog(dialog, trigger);
}

async function confirmArchive() {
  archiveConfirmationDialog.value?.close();
  await archiveConversation();
}

/** PCX-13: "Encerrar conversa" lives in "Mais" at every width; focus returns to it. */
function requestCloseFromMore() {
  closeMore();
  openCloseConfirmation(moreToggle.value);
}

/** @param {EventTarget|null|undefined} trigger */
function openCloseConfirmation(trigger) {
  const dialog = closeConfirmationDialog.value;
  if (
    !(dialog instanceof HTMLDialogElement) ||
    !(trigger instanceof HTMLElement)
  )
    return;
  closureOutcome.value = 'concluido';
  acknowledgePending.value = false;
  closeError.value = '';
  openDialog(dialog, trigger);
}

async function confirmClose() {
  if (hasPendingOrder.value && !acknowledgePending.value) return;
  const closed = await runCommand(
    'close',
    {
      acknowledgePending: acknowledgePending.value,
      expectedVersion: active.value.version,
      outcome: closureOutcome.value,
    },
    'Conversa encerrada. Uma nova mensagem iniciará outro atendimento.',
  );
  if (closed) {
    closeConfirmationDialog.value?.close();
    await nextTick();
    heading.value?.focus();
  } else {
    closeError.value = error.value;
    acknowledgePending.value = false;
  }
}

/** @param {{origin?: unknown, authorKind?: unknown, direction?: unknown}} message */
function messageFrom(message) {
  if (message.authorKind === 'contact') return 'cliente';
  if (message.authorKind === 'assistant') return 'agente';
  if (message.authorKind === 'human' || message.origin === 'device')
    return 'humano';
  return message.direction === 'inbound' ? 'cliente' : 'agente';
}

/** @param {{origin?: unknown, authorKind?: unknown, direction?: unknown}} message */
function messageAuthorLabel(message) {
  if (message.origin === 'device') return 'WhatsApp da linha';
  const from = messageFrom(message);
  if (from === 'cliente') return active.value?.contact.label ?? 'Cliente';
  if (from === 'humano') return 'Vendedor';
  return brand.assistant.name;
}

/**
 * Glossário (achado 5): one name for the assistant, from the brand, and the
 * role only where the author's name does not already say it.
 *
 * @param {{origin?: unknown, authorKind?: unknown, direction?: unknown}} message
 */
function messageRoleLabel(message) {
  return messageFrom(message) === 'agente' ? 'IA' : '';
}

/**
 * INBOX-RD-03: the messages that open a group show the avatar and the name
 * (see message-groups.js for when a group breaks).
 */
const messageGroupStarts = computed(() =>
  groupStarts(detail.value?.messages ?? []),
);

// Follow the same local calendar as the per-message timestamps.
const threadDays = computed(() => {
  const headings = new Map();
  let previous = '';
  for (const message of detail.value?.messages ?? []) {
    const date = new Date(message.occurredAt ?? '');
    if (Number.isNaN(date.getTime())) continue;
    const day = date.toDateString();
    if (day !== previous) {
      headings.set(
        message.id,
        day === now.value.toDateString() ? 'Hoje' : LIST_DATE.format(date),
      );
      previous = day;
    }
  }
  return headings;
});

/**
 * What a screen reader hears before each message, grouped or not: author
 * (with the role where the name does not say it) and time.
 *
 * @param {Record<string, any>} message
 */
function messageSpoken(message) {
  const role = messageRoleLabel(message);
  const author = messageAuthorLabel(message);
  return `${role ? `${author}, ${role}` : author}, ${messageWhen(message.occurredAt)}:`;
}

/** @param {Record<string, any>} message */
function messageHasText(message) {
  return (
    !message.media &&
    !['audio', 'image', 'video'].includes(message.type) &&
    Boolean(messageCaption(message))
  );
}

/**
 * INBOX-RD-08 (design.md §8 Tabs): the Atendimento panel's two sections.
 * Arrows, Home and End move between them; only the selected one is a stop.
 */
const CONTEXT_TABS = Object.freeze([
  Object.freeze({ value: 'orders', label: 'Pedidos e assuntos' }),
  Object.freeze({ value: 'summary', label: 'Resumo' }),
]);
/** @type {import('vue').Ref<HTMLButtonElement[]>} */
const contextTabButtons = ref([]);

/** @param {KeyboardEvent} event @param {number} index */
async function contextTabKeydown(event, index) {
  const last = CONTEXT_TABS.length - 1;
  /** @type {Record<string, number>} */
  const moves = {
    ArrowLeft: index === 0 ? last : index - 1,
    ArrowRight: index === last ? 0 : index + 1,
    Home: 0,
    End: last,
  };
  const target = moves[event.key];
  if (target === undefined) return;
  event.preventDefault();
  contextTab.value = CONTEXT_TABS[target].value;
  await nextTick();
  contextTabButtons.value[target]?.focus();
}

/** Hide transport labels while retaining genuine captions on media. @param {Record<string, any>} message */
function messageCaption(message) {
  const caption = String(message.preview ?? '');
  return (message.media ||
    ['audio', 'image', 'video'].includes(message.type)) &&
    /^(áudio|audio|imagem|foto|vídeo|video)(?:\s+(?:recebid[oa]|enviad[oa]))?\.?$/iu.test(
      caption.trim(),
    )
    ? ''
    : caption;
}

/** INBOX-DELIVERY-01: consult the existing attempt; never create another send.
 * @param {string} messageId
 */
async function checkMessageDelivery(messageId) {
  if (deliveryCheckingId.value || !activeId.value || !detail.value) return;
  detailController?.abort();
  detailController = undefined;
  const id = activeId.value;
  const controller = new AbortController();
  deliveryCheckController = controller;
  const trigger = globalThis.document.activeElement;
  deliveryCheckingId.value = messageId;
  deliveryCheckNotice.value = '';
  deliveryCheckError.value = '';
  deliveryCheckFailedId.value = '';
  try {
    const response = await request(
      `/api/v1/inbox/conversations/${encodeURIComponent(id)}`,
      { signal: controller.signal },
    );
    if (controller.signal.aborted || activeId.value !== id) return;
    const updated = response.data.messages?.find(
      (message) => message.id === messageId,
    );
    const current = detail.value?.messages.find(
      (message) => message.id === messageId,
    );
    if (!updated || !current) throw new Error('Message status unavailable');
    // Only delivery fields change; drafts, subjects and the thread stay intact.
    current.deliveryStatus = updated.deliveryStatus;
    current.deliveryErrorCode = updated.deliveryErrorCode;
    current.deliveryEvidence = updated.deliveryEvidence;
    current.status = updated.status;
    const notices = {
      sent: 'Envio confirmado pelo serviço de mensagens.',
      delivered: 'Mensagem entregue.',
      read: 'Mensagem lida.',
      failed: 'Falha confirmada. Consulte a evidência do envio original.',
    };
    deliveryCheckNotice.value =
      notices[updated.deliveryStatus] ??
      'Ainda não há confirmação do envio. Não repita a mensagem enquanto o resultado estiver incerto.';
    await nextTick();
    if (
      activeId.value === id &&
      !trigger?.isConnected &&
      globalThis.document.activeElement === globalThis.document.body
    ) {
      thread.value?.focus();
    }
  } catch (cause) {
    if (controller.signal.aborted || activeId.value !== id) return;
    if ([403, 404].includes(Number(cause?.status))) {
      conversationDenied(id);
      return;
    }
    deliveryCheckFailedId.value = messageId;
    deliveryCheckError.value =
      'Não foi possível verificar o envio agora. Tente novamente. O histórico foi preservado.';
  } finally {
    if (deliveryCheckController === controller) deliveryCheckingId.value = '';
  }
}

/**
 * The API said no to this text, so it did not leave. A lost connection or an
 * unexpected failure may come after the message was accepted.
 * @param {any} cause
 */
function sendRefused(cause) {
  const status = Number(cause?.status);
  return (
    cause?.problem?.accepted === false ||
    status === 503 ||
    (status >= 400 && status < 500 && status !== 408)
  );
}

/** @param {unknown} cause @param {string} [path] the command that failed */
function describeError(cause, path = '') {
  const status = Number(/** @type {any} */ (cause)?.status);
  const requestId = /** @type {any} */ (cause)?.problem?.request_id;
  const suffix = requestId ? ` (id ${requestId})` : '';
  const code = String(/** @type {any} */ (cause)?.code ?? '');
  if (code === 'NON_PRODUCTION_CONVERSATION')
    return 'Esta conversa é de teste e não envia mensagens pelo WhatsApp.';
  if (code === 'WHATSAPP_SEND_UNAVAILABLE')
    return 'Não foi possível enviar pelo WhatsApp desta linha. Seu rascunho foi mantido.';
  if (code === 'INBOX_SEND_UNCONFIRMED')
    return 'Esta mensagem já tem um envio sem confirmação. Confira a evidência do envio original no histórico. Seu rascunho foi mantido.';
  if (path === 'messages') {
    if (!sendRefused(cause))
      return `Não foi possível confirmar o envio. Seu texto foi mantido. Confira o histórico antes de enviar de novo.${suffix}`;
    return `Mensagem não enviada. Seu texto foi mantido. ${describeError(cause)}`;
  }
  // RFC 052: the loss and reminder commands refuse with a code of their own.
  const known = turnCommandError(code);
  if (known) return `${known}${suffix}`;
  if (status === 403 && path === 'lead-outcome')
    return `${LOSS_FORBIDDEN}${suffix}`;
  if (status === 403) {
    return `Sem permissão para esta ação. A conversa pode estar com outro vendedor.${suffix}`;
  }
  if (status === 409) {
    return `A conversa mudou enquanto você trabalhava. Os dados foram recarregados.${suffix}`;
  }
  if (status === 429) {
    return `Muitas ações seguidas. Aguarde um instante.${suffix}`;
  }
  if (status >= 500) return `Serviço indisponível no momento.${suffix}`;
  return `Não foi possível concluir a ação.${suffix}`;
}

function invalidateListReads() {
  listEpoch += 1;
  listController?.abort();
  listController = undefined;
  appendController?.abort();
  appendController = undefined;
  appendReading = undefined;
  countController?.abort();
  countController = undefined;
  loadingMore.value = false;
  refreshingList.value = false;
  loading.value = false;
}

/** @param {any} cause */
function invalidListCursor(cause) {
  return (
    cause?.code === 'INVALID_CURSOR' ||
    cause?.message === 'CURSOR_DID_NOT_ADVANCE'
  );
}

function clearInboxAccess(forgetDraft = false) {
  clearPrivateConversation(activeId.value || pendingAccessId, forgetDraft);
  conversations.value = [];
  counts.value = {};
  totalCount.value = 0;
  nextCursor.value = '';
  moreError.value = '';
  moreNeedsRefresh.value = false;
}

/**
 * PCX-17: priority can move a row across any page boundary. Walk a fresh
 * cursor chain in server order and hand over the rows and cursor together.
 * @param {AbortSignal} signal
 */
async function readLoadedPages(signal) {
  const scope = queryState();
  const depth = listDepth;
  /** @type {Map<string, any>} */
  const rows = new Map();
  const cursors = new Set();
  let cursor = '';
  let total;
  do {
    const limit = Math.min(LIST_PAGE_SIZE, depth - rows.size);
    const response = await request(inboxListUrl(scope, limit, cursor), {
      signal,
    });
    signal.throwIfAborted();
    const { items, totalCount, nextCursor: next } = response.data;
    if (scope.consult === 'open' && !listMatchesBucket(items, scope.bucket))
      return null;
    total = totalCount;
    for (const item of items) {
      if (!rows.has(item.id)) rows.set(item.id, item);
    }
    cursor = next ?? '';
    if (cursor && (cursors.has(cursor) || !items.length))
      throw new Error('CURSOR_DID_NOT_ADVANCE');
    cursors.add(cursor);
  } while (cursor && rows.size < depth);
  return { items: [...rows.values()], total, cursor };
}

/** @param {boolean} [silent] */
async function loadInbox(silent = false) {
  if (silent && appendReading) {
    const epoch = listEpoch;
    await appendReading;
    if (epoch !== listEpoch) return;
  }
  const wasLoading = loading.value;
  invalidateListReads();
  const controller = new AbortController();
  listController = controller;
  const scope = listUrl();
  const actor = currentUserId.value;
  const isCurrent = () =>
    controller === listController &&
    actor === currentUserId.value &&
    scope === listUrl();
  // INBOX-RD-02: a silent read (live event, timer, after a command) changes
  // the summary without announcing it; an arrival is announced once, by the
  // shell, and a command by its own status. A read the person asked for
  // (a tab, a filter) still reads its total.
  summaryAnnounces.value = !silent;
  loading.value = wasLoading || !silent;
  refreshingList.value = silent;
  if (!silent) moreError.value = '';
  // RFC 052 P2: the totals and the list are read in parallel; a slow or failed
  // list no longer leaves the tabs without their numbers.
  void loadCounts();
  try {
    const page = await readLoadedPages(controller.signal).catch((cause) => {
      // A cursor can become invalid between requests (for example on key
      // rotation). Try once from the beginning, without publishing partial rows.
      if (!isCurrent() || !invalidListCursor(cause)) throw cause;
      return readLoadedPages(controller.signal);
    });
    if (!isCurrent()) return;
    moreError.value = '';
    moreNeedsRefresh.value = false;
    // P1-D: a server older than RFC 052 ignores `bucket` and answers the same
    // list for every tab. Show an error, never that list and never its totals.
    if (!page) {
      showListUnsupported();
      await selectVisibleConversation();
      return;
    }
    const scrollTop = conversationList.value?.scrollTop ?? 0;
    const focused = document.activeElement;
    const listHadFocus = conversationList.value?.contains(focused);
    listUnsupported.value = false;
    observeUnread(page.items);
    conversations.value = page.items;
    totalCount.value = page.total;
    nextCursor.value = page.cursor;
    now.value = new Date();
    listError.value = '';
    await nextTick();
    if (!isCurrent()) return;
    if (conversationList.value) conversationList.value.scrollTop = scrollTop;
    restoreListScroll();
    if (listHadFocus && document.activeElement === document.body) {
      const target =
        focused instanceof HTMLElement && focused.isConnected
          ? focused
          : listSummary.value;
      target?.focus({ preventScroll: true });
    }
    refreshingList.value = false;
    await selectVisibleConversation();
  } catch (cause) {
    if (isCurrent() && /** @type {any} */ (cause)?.name !== 'AbortError') {
      const refused = [401, 403].includes(Number(cause?.status));
      if (refused) clearInboxAccess(true);
      listError.value =
        'Não foi possível atualizar a Caixa de Entrada. Os resultados exibidos podem estar desatualizados.';
      // The address names its conversation: a failed list does not hide it.
      if (!refused && props.conversationId && !detail.value && !failedId.value)
        void selectConversation(props.conversationId);
    }
  } finally {
    if (isCurrent()) {
      listController = undefined;
      loading.value = false;
      refreshingList.value = false;
      if (unreadFocusPending) void focusFirstUnread();
    }
  }
}

/** P1-D: the list state for a server without the turn contract. */
function showListUnsupported() {
  conversations.value = [];
  totalCount.value = 0;
  nextCursor.value = '';
  counts.value = {};
  countController?.abort();
  listUnsupported.value = true;
  listError.value =
    'Esta versão do servidor ainda não oferece as abas por vez de responder. Tente de novo em alguns minutos.';
  now.value = new Date();
}

/** PCX-17: append the official next page without disturbing the open conversation.
 * @param {MouseEvent} event
 */
function loadMoreConversations(event) {
  if (loading.value || loadingMore.value || refreshingList.value) return;
  if (moreNeedsRefresh.value) return loadInbox();
  if (!nextCursor.value) return;
  const reading = appendConversations(nextCursor.value, event.currentTarget);
  appendReading = reading;
  return reading;
}

/** @param {string} cursor @param {EventTarget|null} trigger */
async function appendConversations(cursor, trigger) {
  const scope = listUrl();
  const epoch = listEpoch;
  const actor = currentUserId.value;
  const controller = new AbortController();
  appendController?.abort();
  appendController = controller;
  loadingMore.value = true;
  moreError.value = '';
  const isCurrent = () =>
    controller === appendController &&
    !controller.signal.aborted &&
    epoch === listEpoch &&
    actor === currentUserId.value &&
    scope === listUrl();
  try {
    const response = await request(listUrl(LIST_PAGE_SIZE, cursor), {
      signal: controller.signal,
    });
    if (!isCurrent()) return;
    // P1-D also guards the later pages: never append what is not this tab's.
    if (
      consult.value === 'open' &&
      !listMatchesBucket(response.data.items, bucket.value)
    ) {
      showListUnsupported();
      await selectVisibleConversation();
      return;
    }
    const returnedCursor = response.data.nextCursor ?? '';
    if (returnedCursor === cursor) throw new Error('CURSOR_DID_NOT_ADVANCE');
    const known = new Set(conversations.value.map((item) => item.id));
    const additions = response.data.items.filter((item) => {
      if (known.has(item.id)) return false;
      known.add(item.id);
      return true;
    });
    observeUnread(additions);
    const restoreFocus = document.activeElement === trigger;
    const scrollTop = conversationList.value?.scrollTop ?? 0;
    conversations.value = [...conversations.value, ...additions];
    listDepth = Math.max(listDepth, conversations.value.length);
    nextCursor.value = returnedCursor;
    totalCount.value = response.data.totalCount;
    await nextTick();
    if (!isCurrent()) return;
    if (conversationList.value) conversationList.value.scrollTop = scrollTop;
    if (restoreFocus && !nextCursor.value) {
      const firstNew = Array.from(
        conversationList.value?.querySelectorAll('.conversation-row') ?? [],
      ).find((element) =>
        additions.some(
          (item) => item.id === element.getAttribute('data-conversation-id'),
        ),
      );
      (firstNew ?? listSummary.value)?.focus({ preventScroll: true });
    }
  } catch (cause) {
    if (isCurrent() && /** @type {any} */ (cause)?.name !== 'AbortError') {
      if ([401, 403].includes(Number(cause?.status))) {
        clearInboxAccess(true);
        listError.value = describeError(cause);
        return;
      }
      moreNeedsRefresh.value = invalidListCursor(cause);
      moreError.value = moreNeedsRefresh.value
        ? 'A lista mudou. Atualize a lista para continuar; as conversas já carregadas foram preservadas.'
        : 'Não foi possível carregar mais conversas. Tente novamente; as conversas já carregadas foram preservadas.';
    }
  } finally {
    if (controller === appendController) {
      appendController = undefined;
      appendReading = undefined;
      loadingMore.value = false;
    }
  }
}

/**
 * RFC 052: the four tab totals come from one snapshot of the same owner
 * scope, so the numbers never disagree with each other. A failed read hides
 * them rather than keeping stale ones; a consultation shows no tabs.
 */
async function loadCounts() {
  countController?.abort();
  if (!showBuckets.value) {
    counts.value = {};
    return;
  }
  const controller = new AbortController();
  countController = controller;
  try {
    const response = await request(bucketsUrl(), {
      signal: controller.signal,
    });
    if (controller !== countController) return;
    /** @type {Record<string, number>} */
    const next = {};
    for (const item of INBOX_BUCKETS) {
      const total = Number(response.data?.[item.value]);
      if (Number.isFinite(total)) next[item.value] = total;
    }
    counts.value = next;
  } catch (cause) {
    if (
      controller === countController &&
      /** @type {any} */ (cause)?.name !== 'AbortError'
    )
      counts.value = {};
  }
}

/** @param {boolean} [silent] */
async function refreshInbox(silent = false) {
  await loadInbox(silent);
}

/**
 * Work in progress in the open conversation: an unsent draft, or the keyboard
 * in its composer. The list must not take the conversation away from it.
 */
function holdsComposer() {
  const id = activeId.value;
  if (!id) return false;
  if ((replyDrafts.value.get(id) ?? '').trim()) return true;
  const focused = globalThis.document.activeElement;
  return Boolean(focused?.closest?.('.inbox-composer'));
}

/**
 * Keeps the detail pane on a conversation the list actually shows. Without
 * this, searching leaves the reader looking at a conversation that has been
 * filtered out of the list beside it.
 *
 * @param {boolean} [refreshActive] refetch even when the selection is unchanged
 */
async function selectVisibleConversation(refreshActive = true) {
  // CONV-ACL-01: revalidate the suspended selection before a list can replace
  // it, so a lost owner's hidden draft is removed even without a deep link.
  const revalidateId = pendingAccessId;
  pendingAccessId = '';
  if (revalidateId && !props.conversationId) {
    const epoch = listEpoch;
    await selectConversation(revalidateId, true);
    if (epoch !== listEpoch) return;
    if (activeId.value === revalidateId && detail.value)
      keepOpenId = revalidateId;
  }
  // A conversation opened by its address stays open whatever the list shows:
  // it may be archived, filtered out or beyond the 100 loaded.
  if (props.conversationId) {
    const same =
      activeId.value === props.conversationId && Boolean(detail.value);
    if (refreshActive || !same) {
      await selectConversation(props.conversationId, same);
    }
    return;
  }
  const visible = filtered.value;
  // P1-E: a conversation a command just moved to another tab stays selected,
  // and so does one with an unsent draft or the keyboard in its composer.
  const stillVisible =
    visible.some((item) => item.id === activeId.value) ||
    (Boolean(keepOpenId) && keepOpenId === activeId.value) ||
    holdsComposer();
  const nextId = stillVisible ? activeId.value : (visible[0]?.id ?? '');
  if (!nextId) {
    activeId.value = '';
    detail.value = null;
    detailController?.abort();
    detailController = undefined;
    detailLoading.value = false;
    subjectController?.abort();
    subjectState.value = emptySubjects();
    return;
  }
  // Typing in the search box must not refetch the open conversation on every
  // keystroke; only a data refresh or a changed selection needs the request.
  if (stillVisible && !refreshActive && detail.value) return;
  await selectConversation(nextId, stillVisible);
}

/**
 * CONV-ACL-01: a reset can mean this seller lost access to the open thread.
 * Hide its content before revalidation, including dialogs and pending reads.
 * A hidden draft survives revalidation only while access is still allowed.
 * @param {string} [id] @param {boolean} [forgetDraft]
 */
function clearPrivateConversation(id = activeId.value, forgetDraft = false) {
  // Another page may have captured the conversation before the denial/reset.
  invalidateListReads();
  detailController?.abort();
  detailController = undefined;
  subjectController?.abort();
  subjectController = undefined;
  contactController?.abort();
  contactController = undefined;
  deliveryCheckController?.abort();
  deliveryCheckController = undefined;
  detailLoading.value = false;
  if (id && activeId.value === id) {
    activeId.value = '';
    if (!forgetDraft) pendingAccessId = id;
  }
  if (forgetDraft && pendingAccessId === id) pendingAccessId = '';
  if (forgetDraft) actedOnReplySuggestion.value.delete(id);
  handoffReplyQuestions.value = null;
  detail.value = null;
  contactDetail.value = null;
  contactLoading.value = false;
  contactError.value = '';
  contextOpen.value = false;
  contextTab.value = 'orders';
  moreOpen.value = false;
  renaming.value = false;
  draftName.value = '';
  renameBase.value = null;
  renameConflict.value = false;
  renameCurrentKnown.value = false;
  transferring.value = false;
  transferTarget.value = '';
  subjectActionsOpen.value = false;
  subjectState.value = emptySubjects();
  subjectOrderQuery.value = '';
  selectedSubjectOrderId.value = '';
  subjectError.value = '';
  subjectNotice.value = '';
  subjectCorrecting.value = {};
  subjectManyOpen.value = {};
  messageSubjectDrafts.value = {};
  subjectAnswers.value = {};
  subjectAnswerErrors.value = {};
  subjectCommandKeys.clear();
  separatedSubjects.clear();
  deliveryCheckingId.value = '';
  deliveryCheckNotice.value = '';
  deliveryCheckError.value = '';
  deliveryCheckFailedId.value = '';
  actionMessage.value = '';
  error.value = '';
  failedId.value = '';
  manualOrderError.value = '';
  cancelManualOrder();
  closeError.value = '';
  snoozeOpen.value = false;
  reminderAt.value = '';
  reminderError.value = '';
  clearLostDialogState();
  clearReopenDialogState();
  for (const dialog of [
    orderConfirmationDialog,
    contextDialog,
    contactDialog,
    archiveConfirmationDialog,
    closeConfirmationDialog,
    lostDialog,
    reopenDialog,
  ])
    dialog.value?.close();
  if (forgetDraft) {
    replyDrafts.value.delete(id);
    conversations.value = conversations.value.filter((item) => item.id !== id);
    keepOpenId = '';
    if (activeId.value === id) activeId.value = '';
    void nextTick(() => searchInput.value?.focus({ preventScroll: true }));
  }
}

/**
 * CONV-ACL-01: the API refused the open conversation. During a transfer by
 * this very person the outcome of the command decides what to say.
 * @param {string} id
 */
function conversationDenied(id) {
  clearPrivateConversation(id, true);
  if (departure && departure.id === id) {
    departure.denied = true;
    return;
  }
  showConversationDenied();
}

function showConversationDenied() {
  error.value = 'Esta conversa não está disponível para seu acesso.';
  notify(error.value, { informational: true });
  void focusPaneState();
}

/**
 * The conversation gave way to a pane without content. Whoever was reading it
 * goes to the title of what is left, never to `body`; on the notebook a
 * person still in the list stays there.
 */
async function focusPaneState() {
  await nextTick();
  const focused = globalThis.document.activeElement;
  if (focused && focused !== globalThis.document.body && !isSinglePane())
    return;
  (failedTitle.value ?? paneTitle.value)?.focus();
}

async function retryConversation() {
  const id = props.conversationId || activeId.value;
  if (!id) return;
  error.value = '';
  failedId.value = '';
  await selectConversation(id);
  if (activeId.value !== id || !detail.value) return;
  await focusConversationTitle(null, id);
}

/**
 * Reads the conversation and then its Subjects; while the conversation is
 * read, `conversationReading` holds it.
 * @param {string} id @param {boolean} [silent]
 */
function selectConversation(id, silent = false) {
  const reading = readConversation(id, silent);
  conversationReading = reading;
  const settle = () => {
    if (conversationReading === reading) conversationReading = undefined;
  };
  reading.then(settle, settle);
  return reading;
}

/** @param {string} id @param {boolean} [silent] */
async function readConversation(id, silent = false) {
  if (!id) return;
  deliveryCheckController?.abort();
  deliveryCheckingId.value = '';
  detailController?.abort();
  subjectController?.abort();
  const controller = new AbortController();
  detailController = controller;
  if (activeId.value !== id) {
    orderSubjectsReady.value = false;
    keepOpenId = '';
    failedId.value = '';
    error.value = '';
    actionMessage.value = '';
    cancelManualOrder();
    contextDialog.value?.close();
    contactDialog.value?.close();
    contextOpen.value = false;
    contextTab.value = 'orders';
    subjectActionsOpen.value = false;
    contactController?.abort();
    contactDetail.value = null;
    deliveryCheckNotice.value = '';
    deliveryCheckError.value = '';
    deliveryCheckFailedId.value = '';
    detail.value = null;
    threadFollowsLatest = true;
    moreOpen.value = false;
    subjectOrderQuery.value = '';
    selectedSubjectOrderId.value = '';
    renaming.value = false;
    renameBase.value = null;
    renameConflict.value = false;
    transferring.value = false;
    subjectState.value = emptySubjects();
    subjectError.value = '';
    subjectNotice.value = '';
    subjectCorrecting.value = {};
    subjectManyOpen.value = {};
    messageSubjectDrafts.value = {};
    subjectAnswers.value = {};
    subjectAnswerErrors.value = {};
  }
  activeId.value = id;
  if (!silent) detailLoading.value = true;
  try {
    const response = await request(
      `/api/v1/inbox/conversations/${encodeURIComponent(id)}`,
      { signal: controller.signal },
    );
    if (controller !== detailController || activeId.value !== id) return;
    detail.value = response.data;
    if (failedId.value) {
      failedId.value = '';
      error.value = '';
    }
    markReadingRead(response.data);
    void loadSubjects(id);
  } catch (cause) {
    if (
      controller === detailController &&
      activeId.value === id &&
      /** @type {any} */ (cause)?.name !== 'AbortError'
    ) {
      if ([403, 404].includes(Number(cause?.status))) {
        conversationDenied(id);
      } else {
        error.value = 'Não foi possível carregar a conversa selecionada.';
        if (!silent || !renaming.value) {
          detail.value = null;
          failedId.value = id;
          void focusPaneState();
        }
      }
    }
  } finally {
    if (controller === detailController && activeId.value === id)
      detailLoading.value = false;
  }
}

/** @returns {Record<string, any>} what a conversation without subjects reads. */
function emptySubjects() {
  return {
    currentSubjectId: null,
    links: [],
    needsSubjectMessageIds: [],
    orders: [],
    ordersHasMore: false,
    subjects: [],
  };
}

/**
 * Reads the conversation's Subjects; while it runs, `subjectsReading` holds it.
 * @param {string} conversationId
 */
function loadSubjects(conversationId) {
  const reading = readSubjects(conversationId);
  subjectsReading = reading;
  const settle = () => {
    if (subjectsReading === reading) subjectsReading = undefined;
  };
  reading.then(settle, settle);
  return reading;
}

/** @param {string} conversationId */
async function readSubjects(conversationId) {
  subjectController?.abort();
  const controller = new AbortController();
  subjectController = controller;
  try {
    const response = await request(
      `/api/v1/inbox/conversations/${encodeURIComponent(conversationId)}/subjects?order=${encodeURIComponent(subjectOrderQuery.value.trim())}`,
      { signal: controller.signal },
    );
    if (controller !== subjectController || activeId.value !== conversationId)
      return;
    const subjects = response.data;
    if (
      !Array.isArray(subjects?.subjects) ||
      !Array.isArray(subjects.links) ||
      !Array.isArray(subjects.orders)
    ) {
      throw new Error('Invalid conversation subjects response');
    }
    // CP-16: an API that does not flag messages yet asks nothing.
    subjectState.value = {
      ...subjects,
      needsSubjectMessageIds: Array.isArray(subjects.needsSubjectMessageIds)
        ? subjects.needsSubjectMessageIds
        : [],
    };
    // A question open under "Mais de um" or "Corrigir" keeps the boxes the
    // seller is checking through a silent live refresh; every other message
    // reads its links again. Only a change of conversation drops them all.
    const known = new Set(subjects.subjects.map((subject) => subject.id));
    const drafts = messageSubjectDrafts.value;
    messageSubjectDrafts.value = Object.fromEntries(
      (detail.value?.messages ?? []).map((message) => [
        message.id,
        (subjectManyOpen.value[message.id] ||
          subjectCorrecting.value[message.id]) &&
        Array.isArray(drafts[message.id])
          ? drafts[message.id].filter((/** @type {string} */ id) =>
              known.has(id),
            )
          : subjects.links
              .filter((link) => link.messageId === message.id)
              .map((link) => link.subjectId),
      ]),
    );
    subjectError.value = '';
    orderSubjectsReady.value = true;
  } catch (cause) {
    if (controller === subjectController && cause?.name !== 'AbortError') {
      orderSubjectsReady.value = false;
      if ([403, 404].includes(Number(cause?.status))) {
        conversationDenied(conversationId);
        return;
      }
      subjectError.value =
        'Não foi possível consultar os assuntos desta conversa.';
    }
  }
}

/**
 * A command retried after a timeout or a lost answer keeps its idempotency
 * key, so the API replays it instead of acting twice; success or a conflict
 * ends that key.
 *
 * @param {unknown[]} parts what makes two attempts the same command
 * @param {(idempotencyKey: string) => Promise<any>} send
 */
async function keyedSubjectCommand(parts, send) {
  const signature = JSON.stringify(parts);
  const idempotencyKey = subjectCommandKeys.get(signature) ?? commandKey();
  subjectCommandKeys.set(signature, idempotencyKey);
  try {
    const response = await send(idempotencyKey);
    subjectCommandKeys.delete(signature);
    return response;
  } catch (cause) {
    if (/** @type {any} */ (cause)?.status === 409)
      subjectCommandKeys.delete(signature);
    throw cause;
  }
}

/** @param {'create'|'select'} kind @param {string|null} [target] */
async function subjectCommand(kind, target = null) {
  if (!active.value || subjectBusy.value) return;
  subjectBusy.value = true;
  subjectError.value = '';
  subjectNotice.value = '';
  const conversationId = active.value.id;
  const base = `/api/v1/inbox/conversations/${encodeURIComponent(conversationId)}`;
  try {
    await keyedSubjectCommand([conversationId, kind, target, []], (key) =>
      kind === 'create'
        ? request(`${base}/subjects`, {
            body: { orderId: target },
            idempotencyKey: key,
            method: 'POST',
          })
        : request(
            `${base}/subjects/${encodeURIComponent(String(target))}/select`,
            { body: {}, idempotencyKey: key, method: 'POST' },
          ),
    );
    if (kind === 'create') selectedSubjectOrderId.value = '';
    await loadSubjects(conversationId);
    if (activeId.value !== conversationId) return;
    if (!subjectError.value) {
      subjectNotice.value =
        kind === 'select'
          ? 'Pronto. O agente passa a usar este.'
          : 'Assunto criado. O agente passa a usar este.';
    }
    await nextTick();
    subjectHeading.value?.focus();
  } catch (cause) {
    if (activeId.value !== conversationId) return;
    subjectError.value = describeError(cause);
    if (/** @type {any} */ (cause)?.status === 409)
      await loadSubjects(conversationId);
  } finally {
    subjectBusy.value = false;
  }
}

/**
 * CP-14/CP-16: the seller's answer is a human link that also resolves the
 * agent's review; "Nenhum pedido" sends `[]`. "Separar como novo assunto"
 * first creates a general subject, kept while its link is retried, and
 * "Ligar aos marcados" sends the boxes checked under "Mais de um".
 * UXA-05: the outcome is written in the message itself and takes the focus,
 * never the Detalhes panel that is hidden below 1440 px.
 *
 * @param {string} messageId
 * @param {string[]|'separate'|'marked'} choice
 */
async function answerMessageSubject(messageId, choice) {
  if (!active.value || subjectBusy.value) return;
  if (choice === 'marked' && !messageSubjectDrafts.value[messageId]?.length) {
    subjectAnswerErrors.value = {
      ...subjectAnswerErrors.value,
      [messageId]: 'Marque pelo menos um pedido ou escolha “Nenhum pedido”.',
    };
    return;
  }
  subjectBusy.value = true;
  subjectAnswerErrors.value = { ...subjectAnswerErrors.value, [messageId]: '' };
  const conversationId = active.value.id;
  const base = `/api/v1/inbox/conversations/${encodeURIComponent(conversationId)}`;
  const separatedKey = JSON.stringify([conversationId, messageId]);
  try {
    let subjectIds;
    if (choice === 'separate') {
      let subjectId = separatedSubjects.get(separatedKey);
      if (!subjectId) {
        const created = await keyedSubjectCommand(
          [conversationId, 'separate', messageId],
          (key) =>
            // CP-30: separating one message does not change which subject
            // the agent uses; only "Usar este" does.
            request(`${base}/subjects`, {
              body: { orderId: null, select: false },
              idempotencyKey: key,
              method: 'POST',
            }),
        );
        subjectId = created?.data?.subject?.id;
        if (!subjectId) throw new Error('Invalid created subject response');
        separatedSubjects.set(separatedKey, subjectId);
      }
      subjectIds = [subjectId];
    } else {
      subjectIds = [
        ...(choice === 'marked'
          ? messageSubjectDrafts.value[messageId]
          : choice),
      ].sort();
    }
    await keyedSubjectCommand(
      [conversationId, 'tag', messageId, subjectIds],
      (key) =>
        request(`${base}/messages/${encodeURIComponent(messageId)}/subjects`, {
          body: { subjectIds },
          idempotencyKey: key,
          method: 'PUT',
        }),
    );
    separatedSubjects.delete(separatedKey);
    // The saved answer is what the message holds now, whatever the reload.
    messageSubjectDrafts.value[messageId] = [...subjectIds];
    await loadSubjects(conversationId);
    if (activeId.value !== conversationId) return;
    closeSubjectQuestion(messageId);
    // A reload that failed (or raced) must not leave the question beside the
    // success text: the message is answered, so it no longer asks.
    subjectState.value = {
      ...subjectState.value,
      needsSubjectMessageIds: subjectState.value.needsSubjectMessageIds.filter(
        (/** @type {string} */ id) => id !== messageId,
      ),
    };
    subjectAnswers.value = {
      ...subjectAnswers.value,
      [messageId]: answerText(subjectIds),
    };
    await nextTick();
    globalThis.document.getElementById(`subject-answer-${messageId}`)?.focus();
  } catch (cause) {
    if (activeId.value !== conversationId) return;
    const status = /** @type {any} */ (cause)?.status;
    subjectAnswerErrors.value = {
      ...subjectAnswerErrors.value,
      // A 409 is a closed conversation, a subject of another contact or a
      // reused key; it reads as the conversation having changed, and reloads.
      [messageId]:
        status === 409 || status === 403
          ? describeError(cause)
          : 'Não deu para salvar. A pergunta continua aqui; tente de novo.',
    };
    if (status === 409) await loadSubjects(conversationId);
  } finally {
    subjectBusy.value = false;
  }
}

/** @param {string[]} subjectIds */
function answerText(subjectIds) {
  if (!subjectIds.length) return 'Marcada sem pedido.';
  const labels = subjectIds.map((id) => {
    const subject = subjectState.value.subjects.find((item) => item.id === id);
    return `ao ${subject ? subjectLabel(subject) : 'novo assunto sem pedido'}`;
  });
  return `Ligada ${LIST_FORMAT.format(labels)} por você.`;
}

/** @param {string} messageId */
function closeSubjectQuestion(messageId) {
  const { [messageId]: _correcting, ...correcting } = subjectCorrecting.value;
  const { [messageId]: _many, ...many } = subjectManyOpen.value;
  const { [messageId]: _error, ...errors } = subjectAnswerErrors.value;
  subjectCorrecting.value = correcting;
  subjectManyOpen.value = many;
  subjectAnswerErrors.value = errors;
}

/** @param {string} messageId */
function toggleSubjectMany(messageId) {
  if (!Array.isArray(messageSubjectDrafts.value[messageId]))
    messageSubjectDrafts.value[messageId] = [];
  subjectManyOpen.value = {
    ...subjectManyOpen.value,
    [messageId]: !subjectManyOpen.value[messageId],
  };
}

/**
 * UXA-09: "Corrigir" opens the same question with the message's current
 * orders already checked, and moves the focus to its first option.
 *
 * @param {string} messageId
 */
async function correctMessageSubject(messageId) {
  const { [messageId]: _previous, ...answers } = subjectAnswers.value;
  subjectAnswers.value = answers;
  messageSubjectDrafts.value[messageId] = subjectState.value.links
    .filter((/** @type {any} */ link) => link.messageId === messageId)
    .map((/** @type {any} */ link) => link.subjectId);
  subjectCorrecting.value = { ...subjectCorrecting.value, [messageId]: true };
  if (!subjectManyOpen.value[messageId]) toggleSubjectMany(messageId);
  await nextTick();
  globalThis.document
    .getElementById(`subject-question-${messageId}`)
    ?.querySelector('button')
    ?.focus();
}

/** @param {string} messageId */
async function cancelSubjectCorrection(messageId) {
  closeSubjectQuestion(messageId);
  messageSubjectDrafts.value[messageId] = subjectState.value.links
    .filter((link) => link.messageId === messageId)
    .map((link) => link.subjectId);
  await nextTick();
  globalThis.document.getElementById(`subject-correct-${messageId}`)?.focus();
}

/**
 * CP-16/UXA-01: a message asks only where the agent stopped on it, or while
 * the seller corrects it; everywhere else it carries no control.
 *
 * @param {{id: string}} message
 */
function showsSubjectQuestion(message) {
  return (
    canAnswerSubjects.value &&
    (subjectReviewIds.value.has(message.id) ||
      Boolean(subjectCorrecting.value[message.id]))
  );
}

/**
 * UXA-01/UXA-09: with two or more subjects, a customer message says quietly
 * which order it went to and who linked it; with one there is nothing to tell.
 *
 * @param {{id: string, direction?: string}} message
 */
function messageSubjectChip(message) {
  if (subjectState.value.subjects.length < 2 || message.direction !== 'inbound')
    return '';
  const links = subjectState.value.links.filter(
    (link) => link.messageId === message.id,
  );
  const labels = links
    .map((link) =>
      subjectState.value.subjects.find(
        (subject) => subject.id === link.subjectId,
      ),
    )
    .filter(Boolean)
    .map(subjectLabel);
  if (!labels.length) return '';
  // CP-14: a person's answer replaces the agent's links, so it names them.
  const kinds = new Set(links.map((link) => link.assignedByKind));
  const by = kinds.has('human')
    ? ' · pelo vendedor'
    : kinds.has('agent')
      ? ' · pelo agente'
      : '';
  return `${labels.join(', ')}${by}`;
}

/** @param {Record<string, any>} subject */
function subjectLabel(subject) {
  if (subject.orderId) return `Pedido ${subject.orderNumber ?? ''}`.trim();
  const number = generalSubjectNumbers.value.get(subject.id);
  return number ? `Assunto sem pedido (${number})` : 'Assunto sem pedido';
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {string} successMessage
 * @param {boolean} [keepOpen] the command moves the conversation to another
 *   tab; it stays open and its detail is read again (P1-C, P1-E)
 * @param {string} [targetId] the conversation the command was decided for; a
 *   selection that moved meanwhile sends nothing
 * @param {(data: any) => unknown} [onAccepted] runs when the API accepts the
 *   command, before the list is read again; `true` ends the wait right there
 */
async function runCommand(
  path,
  body,
  successMessage,
  keepOpen = false,
  targetId = '',
  onAccepted = undefined,
) {
  lastCommandRefused = false;
  if (!active.value || busy.value || mediaSending.value) return;
  if (targetId && active.value.id !== targetId) return false;
  const conversationId = active.value.id;
  // A released command must not end the wait of the next one.
  let released = false;
  busy.value = true;
  error.value = '';
  actionMessage.value = '';
  // Before the POST: a live refresh during the request must not drop the
  // conversation the command is about to move to another tab.
  if (keepOpen) keepOpenId = conversationId;
  try {
    const response = await request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/${path}`,
      {
        body,
        idempotencyKey: commandKey(),
        method: 'POST',
      },
    );
    // Released in the same tick: a render in between would block the field.
    const accepted = onAccepted?.(response.data);
    if (accepted === true) {
      released = true;
      busy.value = false;
    } else {
      await accepted;
    }
    if (activeId.value === conversationId) actionMessage.value = successMessage;
    await loadInbox(true);
    // The list may have failed or been refused (P1-D): the strip still needs
    // the detail's new bucket.
    if (keepOpen && listError.value && activeId.value === conversationId)
      await selectConversation(conversationId, true);
    return true;
  } catch (cause) {
    if (keepOpenId === conversationId) keepOpenId = '';
    if (activeId.value === conversationId)
      error.value = describeError(cause, path);
    const status = /** @type {any} */ (cause)?.status;
    lastCommandRefused = status === 403 || status === 409;
    // 409: the conversation moved. 403 on a loss: ownership moved.
    if (status === 409 || (status === 403 && path === 'lead-outcome'))
      await loadInbox(true);
    else if (
      path === 'messages' &&
      activeId.value === conversationId &&
      /** @type {any} */ (cause)?.code === 'WHATSAPP_SEND_UNAVAILABLE'
    )
      await selectConversation(conversationId, true);
    return false;
  } finally {
    if (!released) busy.value = false;
  }
}

/**
 * The only automation change a person makes is taking the conversation from
 * the bot; ADR 015 removed handing it back.
 *
 * @param {string} path @param {string} successMessage
 */
async function changeAutomation(path, successMessage) {
  await runCommand(
    path,
    {
      expectedVersion: active.value.version,
      reason: 'Ação manual na Caixa de Entrada',
    },
    successMessage,
  );
}

/**
 * The field stays readable and focused while the reply is on its way. Once the
 * API accepts it the field is free again and only the list and the history are
 * read afterwards; a second send waits for the conversation's new version.
 *
 * @param {string} text
 * @param {() => void} onSent clears what was sent, in its own conversation
 */
async function sendReplyText(text, onSent) {
  if (
    !text ||
    !replySendable.value ||
    !active.value ||
    busy.value ||
    mediaSending.value
  )
    return false;
  const conversationId = active.value.id;
  const draftScope = replyDrafts.value;
  const turn = ++textTurn;
  textSendingId.value = conversationId;
  textAccepted.value = false;
  keepComposerFocus(conversationId);
  try {
    return await runCommand(
      'messages',
      {
        content: { text },
        expectedVersion: active.value.version,
        messageType: 'text',
        reason: 'Resposta humana na Caixa de Entrada',
      },
      'Mensagem aceita para envio.',
      true,
      conversationId,
      (data) => {
        textSendingId.value = '';
        // Another session of this browser owns the screen now.
        if (replyDrafts.value !== draftScope) return false;
        onSent();
        const fresh = useAcceptedVersion(conversationId, data);
        textAccepted.value = !fresh;
        if (activeId.value === conversationId) {
          keepComposerFocus(conversationId);
          followOwnMessage();
        }
        return fresh;
      },
    );
  } finally {
    if (turn === textTurn) {
      textSendingId.value = '';
      textAccepted.value = false;
    }
  }
}

/**
 * Sending disables the button that was pressed: the keyboard goes to the
 * field, unless the person is already somewhere else.
 * @param {string} conversationId
 */
function keepComposerFocus(conversationId) {
  const focused = globalThis.document.activeElement;
  if (
    focused &&
    focused !== globalThis.document.body &&
    !focused.closest('.inbox-composer')
  )
    return;
  void nextTick(() => {
    if (activeId.value === conversationId)
      replyInput.value?.focus({ preventScroll: true });
  });
}

/**
 * The answer brings the version the next command needs. A read that started
 * before it would put the old one back.
 * @param {string} conversationId @param {any} data
 * @returns {boolean} whether the conversation can be written to again
 */
function useAcceptedVersion(conversationId, data) {
  const version = Number(data?.conversationVersion);
  if (!Number.isInteger(version) || version < 1) return false;
  const conversation = active.value;
  if (conversation?.id === conversationId && version > conversation.version) {
    detailController?.abort();
    detailController = undefined;
    detailLoading.value = false;
    conversation.version = version;
  }
  return true;
}

async function sendReply() {
  const conversationId = active.value?.id;
  const draft = reply.value;
  await sendReplyText(draft.trim(), () => {
    // A reply to A may finish while B is open. Clear only A's submitted draft,
    // and never erase a newer edit.
    if (replyDrafts.value.get(conversationId) === draft)
      replyDrafts.value.delete(conversationId);
  });
}

async function sendReplySuggestion() {
  const suggestion = replySuggestion.value;
  const conversationId = active.value?.id;
  if (!suggestion || !conversationId) return;
  await sendReplyText(suggestion.text, () => {
    actedOnReplySuggestion.value.set(conversationId, suggestion.key);
  });
}

async function mediaSent() {
  actionMessage.value = 'Mensagem aceita para envio.';
  // The conversation the seller is answering stays open when it changes tab.
  if (activeId.value) keepOpenId = activeId.value;
  followOwnMessage();
  await loadInbox(true);
}

/** RFC 074: the billing link left through the conversation; show it in the thread. */
async function billingSent() {
  if (activeId.value) keepOpenId = activeId.value;
  followOwnMessage();
  await loadInbox(true);
}

async function loadAssignableUsers() {
  if (assignableUsers.value.length) return;
  try {
    const response = await request('/api/v1/users/assignable');
    assignableUsers.value = response.data.users ?? [];
  } catch {
    assignableUsers.value = [];
  }
}

async function openTransfer() {
  if (!canTransfer.value) return;
  closeMore();
  await loadAssignableUsers();
  transferTarget.value = transferOptions.value[0]?.id ?? '';
  transferring.value = true;
  await nextTick();
  transferSelect.value?.focus();
}

function cancelTransfer() {
  transferring.value = false;
  moreToggle.value?.focus();
}

/**
 * CONV-ACL-01: whoever transfers a conversation stops reading it; only an
 * administrator keeps it open. The person leaves for the list with the
 * outcome, instead of meeting the denial their own command caused.
 */
async function confirmTransfer() {
  const conversation = active.value;
  if (!transferTarget.value || !conversation || departure) return;
  const targetName =
    transferOptions.value.find((user) => user.id === transferTarget.value)
      ?.name ?? 'outro vendedor';
  const message = `Atendimento transferido para ${targetName}.`;
  const leaving = { id: conversation.id, denied: false };
  departure = leaving;
  let left = false;
  const leave = async () => {
    if (left) return;
    left = true;
    // Another conversation opened meanwhile is not this command's to clear.
    if (activeId.value && activeId.value !== leaving.id)
      replyDrafts.value.delete(leaving.id);
    else clearPrivateConversation(leaving.id, true);
    await leaveForList(leaving.id, message);
  };
  try {
    const transferred = await runCommand(
      'transfer',
      {
        expectedVersion: conversation.version,
        reason: 'Repasse de atendimento na Caixa de Entrada',
        targetUserId: transferTarget.value,
      },
      message,
      false,
      '',
      async () => {
        if (!isAdmin.value || leaving.denied) await leave();
      },
    );
    if (!transferred) {
      if (leaving.denied && !active.value) showConversationDenied();
    } else if (leaving.denied && !left) {
      await leave();
      await loadInbox(true);
    } else if (!left) {
      transferring.value = false;
      await focusConversationTitle(null, leaving.id);
    }
  } finally {
    departure = null;
  }
}

async function claimHandoff() {
  const conversation = active.value;
  const handoff = conversation?.handoff;
  if (!conversation || handoff?.status !== 'pending' || busy.value) return;
  busy.value = true;
  error.value = '';
  actionMessage.value = '';
  try {
    await request(`/api/v1/handoffs/${encodeURIComponent(handoff.id)}/claim`, {
      body: {
        expectedConversationVersion: conversation.version,
        expectedHandoffVersion: handoff.version,
        reasonCode: 'handoff_claimed',
      },
      idempotencyKey: commandKey(),
      method: 'POST',
    });
    if (active.value?.id !== conversation.id) return;
    actionMessage.value = `Atendimento de ${conversation.contact.label} assumido.`;
    await loadInbox(true);
    await selectConversation(conversation.id);
  } catch (cause) {
    if (/** @type {any} */ (cause)?.status === 409) {
      error.value =
        'Este handoff já foi assumido ou mudou. A Caixa de Entrada foi atualizada.';
      await refreshInbox(true);
    } else {
      error.value = describeError(cause);
    }
  } finally {
    busy.value = false;
  }
}

/**
 * PCX-13: the one way to take a conversation, whichever state it is in:
 * claiming the pending handoff (atomic on the server, ADR 009) or taking it
 * from the agent. Once it is yours the reply field appears and takes the
 * focus; the outcome is announced in the status above the conversation.
 */
async function takeOver() {
  const conversation = active.value;
  if (!conversation || !needsTakeover.value || busy.value) return;
  if (pendingHandoff.value) {
    await claimHandoff();
  } else {
    await changeAutomation(
      'takeover',
      `Atendimento de ${conversation.contact.label} assumido.`,
    );
  }
  if (activeId.value !== conversation.id) return;
  await nextTick();
  const field = /** @type {HTMLTextAreaElement|null} */ (replyInput.value);
  if (canReply.value && field && !field.disabled) {
    field.focus();
  } else if (!takeoverButton.value?.isConnected) {
    // The bar left without handing over the reply (someone else took it):
    // the reader lands on the conversation instead of the page body.
    conversationHeading.value?.focus();
  }
}

async function openRename() {
  if (!active.value) return;
  draftName.value = active.value?.contact.displayName ?? '';
  renameBase.value = {
    contactId: active.value.contact.id,
    conversationId: active.value.id,
    expectedVersion: active.value.contact.version,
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
  if (!base) return;
  try {
    const response = await request(
      `/api/v1/inbox/conversations/${encodeURIComponent(base.conversationId)}`,
    );
    if (
      renameBase.value !== base ||
      activeId.value !== base.conversationId ||
      response.data.conversation?.contact?.id !== base.contactId
    )
      return;
    detail.value = response.data;
    renameCurrentKnown.value = true;
  } catch {
    renameCurrentKnown.value = false;
  }
}

async function cancelRename() {
  const base = renameBase.value;
  const hadConflict = renameConflict.value;
  renaming.value = false;
  renameBase.value = null;
  renameConflict.value = false;
  renameCurrentKnown.value = false;
  if (hadConflict && base && activeId.value === base.conversationId) {
    await selectConversation(base.conversationId, true);
  }
  await nextTick();
  renameTrigger.value?.focus();
}

async function saveName() {
  const base = renameBase.value;
  if (
    !base ||
    active.value?.id !== base.conversationId ||
    busy.value ||
    renameConflict.value
  )
    return;
  busy.value = true;
  error.value = '';
  actionMessage.value = '';
  try {
    await request(
      `/api/v1/contacts/${encodeURIComponent(base.contactId)}/name`,
      {
        body: {
          displayName: draftName.value.trim(),
          expectedVersion: base.expectedVersion,
          reason: 'Nome do contato ajustado na Caixa de Entrada',
        },
        method: 'POST',
      },
    );
    if (renameBase.value !== base) return;
    actionMessage.value = 'Nome do contato atualizado.';
    renaming.value = false;
    renameBase.value = null;
    await loadInbox(true);
    await nextTick();
    renameTrigger.value?.focus();
  } catch (cause) {
    if (Number(cause?.status) === 409) {
      renameConflict.value = true;
      await refreshConflictName();
      await nextTick();
      nameInput.value?.focus();
    } else {
      error.value = describeError(cause);
    }
  } finally {
    busy.value = false;
  }
}

function clearSearch() {
  query.value = '';
  void nextTick(() => searchInput.value?.focus());
}

/**
 * Live events arrive in bursts (a takeover bumps the conversation and queues a
 * message). Collapse them into a single silent refresh so the panel never
 * flickers or stampedes the read model.
 */
function scheduleLiveRefresh() {
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  refreshTimer = globalThis.setTimeout(async () => {
    refreshTimer = 0;
    const orderChanged = orderChangedLive;
    orderChangedLive = false;
    await refreshInbox(true);
    // Together with the refreshed header, so the summary reads once.
    if (orderChanged) orderRevision.value += 1;
  }, LIVE_REFRESH_DELAY_MS);
}

watch(query, () => void selectVisibleConversation(false));
// A consultation has no tabs, so "Só pedidos prontos" cannot apply to it.
watch(draftConsult, (value) => {
  if (value !== 'open') draftOrderReady.value = false;
});
// The sheet may change several filters at once: one read.
watch(
  [bucket, ownerScope, orderReadyOnly, consult, ownerFilter],
  (next, previous) => {
    keepOpenId = '';
    listDepth = LIST_PAGE_SIZE;
    listScroll = 0;
    restoreScroll = false;
    detailController?.abort();
    detailController = undefined;
    detailLoading.value = false;
    subjectController?.abort();
    subjectController = undefined;
    // The rows (and, when the scope itself changed, the totals) of the
    // previous tab must not sit under the new tab's name, clickable, while
    // the list loads or if it fails.
    conversations.value = [];
    totalCount.value = 0;
    nextCursor.value = '';
    moreError.value = '';
    moreNeedsRefresh.value = false;
    if (next.slice(1).some((value, index) => value !== previous[index + 1]))
      counts.value = {};
    void refreshInbox();
  },
);
watch(
  [
    currentUserId,
    isAdmin,
    () => sessionUser.value?.canReadAllPersonalWhatsApp === true,
  ],
  ([actor], [previousActor]) => {
    if (actor !== previousActor) {
      listDepth = LIST_PAGE_SIZE;
      listScroll = 0;
      restoreScroll = false;
      listActor = actor;
    }
    clearInboxAccess(actor !== previousActor);
    if (actor) void refreshInbox(true);
  },
);
watch(
  () => props.conversationId,
  async (id, previous) => {
    if (id) {
      // On a phone the row is gone while the conversation loads.
      if (isSinglePane() && id !== activeId.value) void focusPaneState();
      await selectConversation(
        id,
        id === activeId.value && Boolean(detail.value),
      );
      // On a phone the list gives way to the conversation; focus follows it.
      if (isSinglePane()) {
        await nextTick();
        conversationHeading.value?.focus();
      }
      return;
    }
    await selectVisibleConversation(false);
    if (isSinglePane() && previous) {
      await nextTick();
      /** @type {HTMLElement|null} */ (
        globalThis.document.querySelector(
          `.conversation-row[data-conversation-id="${CSS.escape(previous)}"]`,
        )
      )?.focus();
    }
  },
);
watch(
  () => [
    activeId.value,
    detail.value?.messages?.length,
    detailLoading.value,
    subjectState.value.subjects.length,
    subjectState.value.links.length,
  ],
  () => void anchorThread(),
  { flush: 'post' },
);
// The place in the browser history, kept while the Inbox is still the page.
watch(
  () => route.fullPath,
  () => {
    if (route.path.startsWith('/inbox')) inboxPosition = historyPosition();
  },
  { flush: 'post' },
);
watch(workspaceView, restoreListScroll, { flush: 'post' });
// INBOX-RD-02: the notice follows what the list draws and where it scrolled.
watch(
  () => [rowCards.value, inboxUnread?.count.value, workspaceView.value],
  () => measureUnreadView(),
  { flush: 'post' },
);
watch(
  liveEvent,
  (event) => {
    if (!event) return;
    if (
      manualOrderConfirmation.value &&
      (event.reset ||
        (event.type === 'identity.user.changed' &&
          (!event.userId || event.userId === currentUserId.value)) ||
        (['inbox.conversation.changed', 'inbox.contact.changed'].includes(
          event.type,
        ) &&
          (!event.conversationId || event.conversationId === activeId.value)))
    ) {
      cancelManualOrder();
      actionMessage.value =
        'Os dados podem ter mudado. Confira a conversa antes de criar o pedido.';
    }
    if (event.reset) {
      // A reset intentionally carries no hidden conversation id. Abort older
      // pages too, so a delayed response cannot put revoked data back on screen.
      clearInboxAccess();
    }
    // PLI-08: an order changed elsewhere; Detalhes › Pedido reads it again.
    if (event.reset || event.type === 'inbox.order.changed') {
      orderChangedLive = true;
    }
    scheduleLiveRefresh();
  },
  { flush: 'sync' },
);
watch(liveConnection, (state, previous) => {
  if (state === 'conectado' && previous !== 'conectado') {
    void refreshInbox(true);
  }
});
/**
 * A silent read of the tab and its counts, only while this browser tab is
 * visible and nothing is being sent or loaded. The cursor walk refreshes the
 * loaded rows and counts without interrupting reading or composing.
 */
async function periodicRefresh() {
  lastPeriodicAt = Date.now();
  if (globalThis.document.visibilityState !== 'visible') return;
  if (loading.value || loadingMore.value || refreshingList.value || busy.value)
    return;
  if (
    snoozeOpen.value ||
    renaming.value ||
    globalThis.document.querySelector('dialog[open]')
  )
    return;
  await refreshInbox(true);
}

function visibilityChanged() {
  if (globalThis.document.visibilityState !== 'visible') return;
  if (Date.now() - lastPeriodicAt >= PERIODIC_REFRESH_MS) {
    void periodicRefresh();
    return;
  }
  // Pairing can finish in another tab between regular Inbox refreshes.
  if (
    active.value?.personalLine &&
    ownedByMe.value &&
    !busy.value &&
    !mediaSending.value &&
    !globalThis.document.querySelector('dialog[open]')
  )
    void selectConversation(active.value.id, true);
}

onMounted(() => {
  phoneQuery?.addEventListener('change', phoneChanged);
  lastPeriodicAt = Date.now();
  periodicTimer = globalThis.setInterval(
    () => void periodicRefresh(),
    PERIODIC_REFRESH_MS,
  );
  globalThis.document.addEventListener('visibilitychange', visibilityChanged);
  globalThis.addEventListener('resize', measureUnreadView, { passive: true });
  heading.value?.focus();
  void refreshInbox();
  void loadAssignableUsers();
  waitingClockTimer = globalThis.setInterval(() => {
    now.value = new Date();
  }, 30_000);
});
onBeforeUnmount(() => {
  // Not after a logout: the next session starts with no memory of this one.
  if (currentUserId.value && currentUserId.value === listActor)
    rememberInbox(toRaw(replyDrafts.value), {
      userId: listActor,
      conversationId: props.conversationId || activeId.value,
      position: inboxPosition,
      state: queryState(),
      scrollTop: listScroll,
      depth: listDepth,
    });
  cancelManualOrder();
  threadResizeObserver?.disconnect();
  threadResizeObserver = undefined;
  /** @type {any} */ (filterSheet.value)?.close();
  contextDialog.value?.close();
  contactDialog.value?.close();
  contactController?.abort();
  phoneQuery?.removeEventListener('change', phoneChanged);
  invalidateListReads();
  detailController?.abort();
  deliveryCheckController?.abort();
  subjectController?.abort();
  if (refreshTimer) globalThis.clearTimeout(refreshTimer);
  globalThis.clearInterval(waitingClockTimer);
  globalThis.clearInterval(periodicTimer);
  globalThis.document.removeEventListener(
    'visibilitychange',
    visibilityChanged,
  );
  globalThis.removeEventListener('resize', measureUnreadView);
});
</script>

<template>
  <div
    class="page inbox-page"
    :data-view="workspaceView"
    :data-expanded="conversationExpanded || undefined"
  >
    <div class="inbox-viewbar">
      <h1 ref="heading" class="inbox-title" tabindex="-1">Caixa de Entrada</h1>
      <div class="inbox-toolbar">
        <!-- RFC 052 (INBOX-VEZ-02): whose turn it is, one tab per conversation.
           Selection stays neutral (RFC 022); the count names the tab. -->
        <InboxTabs
          v-if="showBuckets"
          :bucket="bucket"
          :counts="counts"
          @select="selectBucket"
        />

        <!-- D6: on a phone the button leaves the toolbar and sits on the search
           row (the slot below); the same element, moved by the Teleport. -->
        <Teleport to="#inbox-filters-slot" defer :disabled="!isPhone">
          <button
            ref="filtersButton"
            type="button"
            class="inbox-filters-button"
            aria-haspopup="dialog"
            aria-label="Filtros"
            title="Filtrar conversas"
            :aria-expanded="filtersOpen"
            :data-active="activeFilters.length ? 'true' : undefined"
            @click="openFilters"
          >
            <AppIcon name="filters" />Filtros
            <span v-if="activeFilters.length" class="inbox-tab-count"
              >{{ activeFilters.length
              }}<span class="sr-only">
                {{ activeFilters.length === 1 ? 'ativo' : 'ativos' }}</span
              ></span
            >
          </button>
        </Teleport>

        <div
          v-if="activeFilters.length"
          class="inbox-active-filter"
          role="group"
          aria-labelledby="inbox-active-filter-label"
        >
          <span id="inbox-active-filter-label">Filtro:</span>
          <FilterChip
            v-for="filter in activeFilters"
            :key="filter.key"
            :label="filter.label"
            :remove-label="`Remover filtro ${filter.label}`"
            @remove="removeFilter(filter.key)"
          />
          <button
            v-if="activeFilters.length > 1"
            type="button"
            class="quiet"
            @click="clearFilters"
          >
            Limpar filtros
          </button>
        </div>
      </div>
    </div>
    <Teleport to="#inbox-view-tools" defer>
      <button
        v-if="active && !isPhone"
        ref="expandToggle"
        type="button"
        class="quiet inbox-expand-toggle"
        :aria-label="
          conversationExpanded
            ? 'Mostrar lista de conversas'
            : 'Ampliar conversa'
        "
        :title="
          conversationExpanded
            ? 'Mostrar lista de conversas'
            : 'Ampliar conversa'
        "
        :aria-pressed="conversationExpanded"
        @click="toggleConversationWidth"
      >
        <AppIcon :name="conversationExpanded ? 'minimize' : 'maximize'" />
      </button>
    </Teleport>
    <FilterSheet
      ref="filterSheet"
      title="Filtrar conversas"
      @apply="applySheetFilters"
      @clear="clearSheetDraft"
      @close="filtersOpen = false"
    >
      <fieldset
        class="filter-sheet-group"
        aria-describedby="inbox-visibility-hint"
      >
        <legend>Responsável</legend>
        <p id="inbox-visibility-hint" class="filter-sheet-hint">
          {{ visibilityHint }}
        </p>
        <label
          v-for="scope in OWNER_SCOPES"
          :key="scope.value"
          class="filter-sheet-option"
        >
          <input
            v-model="draftOwnerScope"
            type="radio"
            name="inbox-responsavel"
            :value="scope.value"
          />
          {{ scope.label }}
        </label>
      </fieldset>
      <fieldset class="filter-sheet-group">
        <legend>Pedido</legend>
        <!-- RFC 052: "Fechar pedidos" is no longer a queue; it narrows any tab. -->
        <label class="filter-sheet-option">
          <input
            v-model="draftOrderReady"
            type="checkbox"
            :disabled="draftConsult !== 'open'"
            :aria-describedby="
              draftConsult !== 'open' ? 'inbox-ready-hint' : undefined
            "
          />
          Só pedidos prontos
        </label>
        <p
          v-if="draftConsult !== 'open'"
          id="inbox-ready-hint"
          class="filter-sheet-hint"
        >
          Vale só para conversas em andamento.
        </p>
      </fieldset>
      <fieldset class="filter-sheet-group">
        <legend>Consultar</legend>
        <label
          v-for="option in CONSULT_OPTIONS"
          :key="option.value"
          class="filter-sheet-option"
        >
          <input
            v-model="draftConsult"
            type="radio"
            name="inbox-consultar"
            :value="option.value"
          />
          {{ option.label }}
        </label>
      </fieldset>
    </FilterSheet>

    <div v-if="liveStatusMessage" class="inbox-notice inbox-live-notice">
      <p role="status">{{ liveStatusMessage }}</p>
      <button
        v-if="
          liveConnection === 'indisponível' || liveConnection === 'reconectando'
        "
        type="button"
        class="quiet"
        aria-label="Atualizar conversas"
        :disabled="loading"
        @click="refreshInbox()"
      >
        Atualizar
      </button>
    </div>
    <div
      v-if="listError"
      class="inbox-notice inbox-list-error"
      data-tone="error"
    >
      <p role="alert">{{ listError }}</p>
      <button
        type="button"
        class="quiet"
        :aria-disabled="loading ? 'true' : undefined"
        @click="!loading && refreshInbox()"
      >
        Tentar de novo
      </button>
    </div>

    <div
      class="inbox-workspace"
      :data-context="active && contextOpen ? 'open' : 'closed'"
    >
      <div
        id="inbox-bucket-panel"
        class="inbox-list-pane"
        :role="showBuckets ? 'tabpanel' : undefined"
        :aria-label="
          showBuckets ? `Conversas em ${activeBucket.name}` : undefined
        "
      >
        <div class="inbox-search" role="search">
          <label for="inbox-search" class="sr-only"
            >Buscar nas conversas exibidas</label
          >
          <div class="inbox-search-row">
            <div class="search-field">
              <AppIcon class="inbox-search-icon" name="search" />
              <input
                id="inbox-search"
                ref="searchInput"
                v-model="query"
                type="search"
                placeholder="Buscar conversa"
                aria-describedby="inbox-search-help"
              />
              <button
                v-if="query"
                type="button"
                class="quiet inbox-clear-search"
                aria-label="Limpar busca"
                title="Limpar busca"
                @click="clearSearch"
              >
                <AppIcon name="close" />
              </button>
            </div>
            <span id="inbox-filters-slot" class="inbox-filters-slot"></span>
          </div>

          <AppHint id="inbox-search-help" class="inbox-search-hint"
            >Busca nas conversas carregadas.<span class="sr-only">
              Por contato, telefone ou última mensagem.</span
            ></AppHint
          >
        </div>

        <p
          ref="listSummary"
          class="inbox-list-summary"
          role="status"
          :aria-live="summaryAnnounces ? undefined : 'off'"
          tabindex="-1"
        >
          {{
            loading
              ? 'Carregando conversas…'
              : listUnsupported
                ? 'Lista indisponível'
                : visibleConversationLabel
          }}
          <span
            v-if="!loading && showBuckets && !listUnsupported"
            class="inbox-list-order"
            >{{ activeBucket.order }}</span
          >
        </p>
        <!-- INBOX-RD-02: marks out of sight. Not a live region: the shell
             announces each arrival once. -->
        <div
          v-if="unreadNotice"
          class="inbox-notice inbox-live-notice inbox-unread-notice"
        >
          <p>{{ unreadNotice }}</p>
          <button type="button" class="quiet" @click="showUnread">
            Ver mensagens novas
          </button>
        </div>
        <ul
          ref="conversationList"
          class="inbox-list"
          aria-label="Conversas"
          :aria-busy="loading || loadingMore"
          @scroll.passive="listScrolled"
        >
          <li
            v-for="{ conversation, time, badges, line } in rowCards"
            :key="conversation.id"
          >
            <!-- RFC 052 card: who and how long; what was said; up to two seals. -->
            <ConversationCard
              :conversation="conversation"
              :time="time"
              :badges="badges"
              :line="line"
              :current="activeId === conversation.id"
              @open="openConversation"
            />
          </li>
          <li v-if="nextCursor || moreNeedsRefresh" class="empty-list">
            <p v-if="moreError" role="alert">{{ moreError }}</p>
            <button
              type="button"
              class="quiet"
              :aria-disabled="
                loading || loadingMore || refreshingList ? 'true' : undefined
              "
              @click="loadMoreConversations"
            >
              {{
                moreNeedsRefresh
                  ? 'Atualizar lista'
                  : loadingMore
                    ? 'Carregando mais conversas…'
                    : 'Ver mais conversas'
              }}
            </button>
          </li>
          <li
            v-if="
              !loading && !filtered.length && !listUnsupported && !listError
            "
            class="empty-list"
          >
            <template v-if="query">
              <h2>Nenhuma conversa encontrada em {{ searchedList }}</h2>
              <p>
                A busca cobre só as conversas carregadas
                {{ showBuckets ? 'desta aba' : 'desta lista' }}. Revise o termo
                ou procure em outra aba.
              </p>
              <div
                class="inbox-search-elsewhere"
                role="group"
                aria-label="Buscar em outra aba"
              >
                <button
                  v-for="item in otherBuckets"
                  :key="item.value"
                  type="button"
                  :aria-label="`Buscar em ${item.name}`"
                  @click="searchInBucket(item.value)"
                >
                  {{ item.label }}
                </button>
              </div>
            </template>
            <!-- PCX-14: nothing matches the filter, which is not an empty Inbox. -->
            <template v-else-if="filteredByChoice">
              <h2>Nenhuma conversa com esse filtro</h2>
              <p>Volte para todas as conversas ou escolha outro filtro.</p>
              <button type="button" @click="clearFilters">
                Limpar filtros
              </button>
            </template>
            <template v-else>
              <h2>{{ activeBucket.emptyTitle }}</h2>
              <p>{{ activeBucket.emptyText }}</p>
            </template>
          </li>
        </ul>
      </div>

      <section
        ref="conversationPane"
        class="inbox-conversation"
        :aria-labelledby="active ? `conversation-${active.id}` : undefined"
        :aria-label="active ? undefined : 'Conversa selecionada'"
      >
        <!-- On a phone the list is not beside the conversation: the way back is
             there while it loads, and when it fails or is refused. -->
        <div v-if="!active && conversationId" class="conv-pending">
          <RouterLink class="conv-back" to="/inbox" title="Conversas">
            <AppIcon name="back" /><span class="sr-only">Conversas</span>
          </RouterLink>
          <h2 ref="paneTitle" tabindex="-1">{{ pendingTitle }}</h2>
        </div>
        <div v-if="error || actionMessage" class="inbox-pane-notices">
          <p v-if="error" role="alert" class="inbox-notice" data-tone="error">
            {{ error }}
          </p>
          <p v-if="actionMessage" role="status" class="inbox-notice">
            {{ actionMessage }}
          </p>
        </div>

        <template v-if="active">
          <header class="conv-head">
            <RouterLink class="conv-back" to="/inbox" title="Conversas">
              <AppIcon name="back" /><span class="sr-only">Conversas</span>
            </RouterLink>
            <ContactMonogram
              class="conv-monogram"
              :name="active.contact.label"
            />
            <div class="conv-title">
              <div class="conv-title-row">
                <h2
                  :id="`conversation-${active.id}`"
                  :aria-label="active.contact.label"
                  ref="conversationHeading"
                  tabindex="-1"
                >
                  <button
                    type="button"
                    class="conv-contact-name"
                    :aria-label="`Dados de ${active.contact.label}`"
                    @click="openContact"
                  >
                    <span>{{ active.contact.label }}</span
                    ><AppIcon name="chevron-down" />
                  </button>
                </h2>
                <!-- PCX-10: the order is a place to go, not a status dressed
                     as a button. The status reads as text in its badge; with
                     no order nothing shows here (Detalhes › Pedido says so). -->
                <RouterLink
                  v-if="headerOrder"
                  ref="orderLink"
                  class="conv-order-link"
                  :to="orderPath"
                  :aria-label="orderLinkLabel"
                >
                  <span class="conv-order-number"
                    >Pedido {{ headerOrder.number }}</span
                  >
                  <span
                    class="badge"
                    :data-tone="
                      headerOrder.status === 'confirmado'
                        ? 'success'
                        : 'warning'
                    "
                    ><AppIcon
                      :name="
                        headerOrder.status === 'confirmado' ? 'check' : 'alert'
                      "
                    />{{ orderStatusLabel(headerOrder.status) }}</span
                  >
                </RouterLink>
              </div>
              <p class="conv-identity">
                {{ activeLine?.identity ?? CHANNEL_LABELS[active.channel] }}
                · {{ serviceLabel }}
              </p>
            </div>
            <!-- The conversation's one primary is "Assumir atendimento" here
                 until a person has it, then "Enviar resposta" in the
                 composer (PCX-13). Two visible at most, the rest under "Mais"
                 (pesquisa UX, achado 1). ADR 015: once a person has the
                 conversation it never goes back to the bot, so there is no
                 hand-back action here. -->
            <div class="conv-actions">
              <button
                v-if="needsTakeover"
                ref="takeoverButton"
                type="button"
                class="primary"
                aria-describedby="takeover-reason"
                :aria-disabled="busy ? 'true' : undefined"
                :aria-busy="busy ? 'true' : undefined"
                @click="takeOver"
              >
                Assumir atendimento
              </button>
              <button
                v-if="createOrderInHeader"
                ref="orderCreateTrigger"
                type="button"
                :aria-disabled="orderCreating || busy ? 'true' : undefined"
                :aria-busy="orderCreating ? 'true' : undefined"
                @click="createOrder()"
              >
                Criar pedido
              </button>
              <div
                v-if="hasMoreActions"
                class="conv-more"
                @keydown.esc.stop="closeMore(true)"
              >
                <button
                  ref="moreToggle"
                  type="button"
                  aria-label="Mais ações"
                  title="Mais ações"
                  aria-controls="conv-more-menu"
                  :aria-expanded="moreOpen"
                  @click="toggleMore"
                >
                  <AppIcon name="more" />
                </button>
                <AnchoredPopover
                  v-model:open="moreOpen"
                  :anchor="moreToggle"
                  label="Mais ações"
                  role="group"
                  id="conv-more-menu"
                  class="conv-more-panel"
                >
                  <div ref="moreMenu" class="conv-more-items">
                    <p class="conv-more-label">Atendimento</p>
                    <button
                      v-if="canTransfer"
                      type="button"
                      :disabled="busy"
                      @click="openTransfer"
                    >
                      <AppIcon name="transfer" />Transferir atendimento
                    </button>
                    <button
                      v-if="canArchiveActive"
                      type="button"
                      :disabled="busy"
                      @click="requestArchiveConfirmation"
                    >
                      <AppIcon name="archive" />Arquivar conversa
                    </button>
                    <button
                      v-if="canUnarchive"
                      type="button"
                      :disabled="busy"
                      @click="
                        closeMore(true);
                        unarchiveConversation();
                      "
                    >
                      <AppIcon name="archive" />Desarquivar conversa
                    </button>
                    <button
                      v-if="canClose"
                      type="button"
                      class="conv-more-danger"
                      :disabled="busy"
                      @click="requestCloseFromMore"
                    >
                      <AppIcon name="close-circle" />Encerrar conversa
                    </button>
                  </div>
                </AnchoredPopover>
              </div>
              <button
                ref="contextToggle"
                type="button"
                class="quiet conv-context-toggle"
                title="Detalhes do atendimento"
                aria-label="Detalhes do atendimento"
                aria-controls="inbox-context"
                :aria-expanded="contextOpen"
                @click="toggleContext()"
              >
                <AppIcon name="panel" />
                <span class="conv-details-label">Detalhes</span>
              </button>
            </div>
          </header>

          <div
            v-if="needsTakeover || pendingHandoff"
            class="inbox-takeover handoff-reason"
          >
            <div id="takeover-reason" class="inbox-takeover-reason">
              <strong>{{ takeoverReason.title }}</strong>
              <span>{{ takeoverReason.detail }}</span>
              <AssistantTakeoverContext
                v-if="!pendingHandoff && active.automationState === 'assistant'"
                :conversation-id="active.id"
                :revision="active.updatedAt ?? ''"
              />
            </div>
          </div>

          <p v-if="!canAct && !isTerminal" class="inbox-notice">
            Esta conversa está sob responsabilidade de outro vendedor. Só quem
            atende ou um administrador pode agir.
          </p>
          <p v-if="active.archivedAt" class="inbox-notice">
            Conversa arquivada. Uma nova mensagem do cliente a devolve à Caixa
            de Entrada.
          </p>

          <form
            v-if="transferring"
            class="transfer-form"
            @submit.prevent="confirmTransfer"
          >
            <label :for="`transfer-${active.id}`"
              >Transferir atendimento para</label
            >
            <select
              :id="`transfer-${active.id}`"
              ref="transferSelect"
              v-model="transferTarget"
            >
              <option
                v-for="user in transferOptions"
                :key="user.id"
                :value="user.id"
              >
                {{ user.name }}
              </option>
            </select>
            <div class="inline-actions">
              <button
                type="submit"
                class="primary"
                :disabled="busy || !transferTarget"
              >
                Confirmar transferência
              </button>
              <button type="button" :disabled="busy" @click="cancelTransfer">
                Cancelar
              </button>
            </div>
            <p v-if="!transferOptions.length">
              Nenhum outro vendedor disponível para receber o atendimento.
            </p>
          </form>

          <ConversationHandoffSummary
            :conversation-id="active.id"
            :handoff="active.handoff ?? null"
            :reply-revision="commercialReplyRevision"
            @commercial-reply-marked="refreshInbox(true)"
            @pending-questions="handoffReplyQuestions = $event"
          />

          <p v-if="deliveryCheckNotice" role="status" class="inbox-notice">
            {{ deliveryCheckNotice }}
          </p>
          <p
            v-if="deliveryCheckError"
            role="alert"
            class="inbox-notice"
            data-tone="error"
          >
            {{ deliveryCheckError }}
          </p>

          <div v-if="detailLoading" class="loading-state thread" role="status">
            Carregando histórico…
          </div>
          <!-- A scrollable history must be reachable by keyboard (WCAG 2.1.1). -->
          <ol
            v-else
            ref="thread"
            class="thread"
            aria-label="Histórico da conversa"
            tabindex="0"
            @scroll.passive="threadScrolled"
            @load.capture="anchorThread"
          >
            <li
              v-for="message in detail.messages"
              :key="message.id"
              class="message"
              :data-message-id="message.id"
              tabindex="-1"
              :data-from="messageFrom(message)"
              :data-side="message.direction === 'outbound' ? 'out' : 'in'"
              :data-group-start="
                messageGroupStarts.has(message.id) ? 'true' : undefined
              "
            >
              <!-- INBOX-RD-03: the author once per group; each message still
                   says who and when to a screen reader. -->
              <div
                v-if="threadDays.has(message.id)"
                class="thread-day"
                aria-hidden="true"
              >
                <time :datetime="message.occurredAt">{{
                  threadDays.get(message.id)
                }}</time>
              </div>
              <div
                v-if="messageGroupStarts.has(message.id)"
                class="msg-head"
                aria-hidden="true"
              >
                <ContactMonogram
                  class="message-avatar"
                  :name="messageAuthorLabel(message)"
                />
                <strong class="msg-author">{{
                  messageAuthorLabel(message)
                }}</strong>
                <span v-if="messageRoleLabel(message)" class="msg-role">{{
                  messageRoleLabel(message)
                }}</span>
              </div>
              <div class="msg-bubble">
                <span class="sr-only">{{ messageSpoken(message) }} </span>
                <p v-if="message.origin === 'lead_recovery'" class="msg-role">
                  Retomada do agente
                </p>
                <p v-if="messageHasText(message)" class="msg-text">
                  {{ messageCaption(message) }}
                </p>
                <time
                  v-if="messageHasText(message)"
                  class="msg-time"
                  aria-hidden="true"
                  :datetime="message.occurredAt"
                  :title="dateTimeBR(message.occurredAt)"
                  >{{ messageWhen(message.occurredAt) }}</time
                >
                <div
                  v-if="quotablePostalCodes(message).length"
                  class="inline-actions"
                >
                  <button
                    v-for="postalCode in quotablePostalCodes(message)"
                    :key="postalCode"
                    type="button"
                    @click="
                      shippingQuote?.open($event.currentTarget, postalCode)
                    "
                  >
                    Cotar para CEP {{ postalCode }}
                  </button>
                </div>
                <MediaMessage
                  v-if="
                    message.media ||
                    (message.direction === 'inbound' &&
                      message.type === 'image')
                  "
                  :media="
                    message.media ?? {
                      mediaId: message.id,
                      kind: 'image',
                      state: 'missing',
                      contentUrl: null,
                    }
                  "
                  :orders="
                    message.direction === 'inbound' ? imageAttachmentOrders : []
                  "
                />
                <p
                  v-if="
                    (message.media ||
                      ['audio', 'image', 'video'].includes(message.type)) &&
                    messageCaption(message)
                  "
                  class="message-media-caption"
                >
                  {{ messageCaption(message) }}
                </p>
                <time
                  v-if="!messageHasText(message)"
                  class="msg-time"
                  aria-hidden="true"
                  :datetime="message.occurredAt"
                  :title="dateTimeBR(message.occurredAt)"
                  >{{ messageWhen(message.occurredAt) }}</time
                >
                <small v-if="message.deliveryMode === 'dev'"
                  >DEV: envio simulado</small
                >
                <small
                  v-if="
                    message.origin === 'device' &&
                    message.deliveryStatus === 'sent'
                  "
                  >Aceita pelo servidor</small
                >
                <MessageDeliveryNotice
                  :message="message"
                  :checking="Boolean(deliveryCheckingId)"
                  :check-failed="deliveryCheckFailedId === message.id"
                  @check="checkMessageDelivery(message.id)"
                />
                <!-- CP-16/UXA-01: no control on every message. The question
                   sits only on the message the agent stopped on, for whoever
                   has the conversation; the others read why it waits. -->
                <fieldset
                  v-if="showsSubjectQuestion(message)"
                  :id="`subject-question-${message.id}`"
                  class="subject-question"
                >
                  <legend>A qual pedido esta mensagem se refere?</legend>
                  <div class="subject-question-options">
                    <button
                      v-for="subject in subjectState.subjects"
                      :key="subject.id"
                      type="button"
                      :aria-disabled="subjectBusy ? 'true' : undefined"
                      @click="answerMessageSubject(message.id, [subject.id])"
                    >
                      {{ subjectLabel(subject) }}
                    </button>
                    <button
                      v-if="subjectState.subjects.length > 1"
                      type="button"
                      :aria-expanded="Boolean(subjectManyOpen[message.id])"
                      :aria-controls="`subject-many-${message.id}`"
                      @click="toggleSubjectMany(message.id)"
                    >
                      Mais de um
                    </button>
                    <button
                      type="button"
                      :aria-disabled="subjectBusy ? 'true' : undefined"
                      @click="answerMessageSubject(message.id, 'separate')"
                    >
                      Separar como novo assunto
                    </button>
                    <button
                      type="button"
                      :aria-disabled="subjectBusy ? 'true' : undefined"
                      @click="answerMessageSubject(message.id, [])"
                    >
                      Nenhum pedido
                    </button>
                    <button
                      v-if="subjectCorrecting[message.id]"
                      type="button"
                      class="quiet"
                      @click="cancelSubjectCorrection(message.id)"
                    >
                      Cancelar
                    </button>
                  </div>
                  <div
                    v-if="subjectManyOpen[message.id]"
                    :id="`subject-many-${message.id}`"
                    class="subject-question-many"
                  >
                    <label
                      v-for="subject in subjectState.subjects"
                      :key="subject.id"
                    >
                      <input
                        v-model="messageSubjectDrafts[message.id]"
                        type="checkbox"
                        :value="subject.id"
                      />
                      {{ subjectLabel(subject) }}
                    </label>
                    <button
                      type="button"
                      :aria-disabled="subjectBusy ? 'true' : undefined"
                      @click="answerMessageSubject(message.id, 'marked')"
                    >
                      Ligar aos marcados
                    </button>
                  </div>
                  <p
                    v-if="subjectAnswerErrors[message.id]"
                    class="subject-question-error"
                    role="alert"
                  >
                    {{ subjectAnswerErrors[message.id] }}
                  </p>
                </fieldset>
                <p
                  v-else-if="subjectReviewIds.has(message.id) && !isTerminal"
                  class="subject-question-hint"
                >
                  O agente não soube a qual pedido esta mensagem se refere.
                  {{
                    needsTakeover
                      ? 'Assuma o atendimento para indicar.'
                      : 'Aguardando o vendedor indicar o pedido.'
                  }}
                </p>
                <p v-if="messageSubjectChip(message)" class="subject-chip">
                  <span :id="`subject-chip-${message.id}`">{{
                    messageSubjectChip(message)
                  }}</span>
                  <button
                    v-if="canAnswerSubjects && !subjectCorrecting[message.id]"
                    :id="`subject-correct-${message.id}`"
                    type="button"
                    class="link-button"
                    :aria-describedby="`subject-chip-${message.id}`"
                    @click="correctMessageSubject(message.id)"
                  >
                    Corrigir
                  </button>
                </p>
                <!-- UXA-05: the answer is confirmed where it was given. -->
                <p
                  v-if="subjectAnswers[message.id]"
                  :id="`subject-answer-${message.id}`"
                  class="subject-answer"
                  role="status"
                  tabindex="-1"
                >
                  {{ subjectAnswers[message.id] }}
                </p>
              </div>
            </li>
            <li v-if="!detail.messages.length" class="empty-list">
              Sem mensagens persistidas.
            </li>
          </ol>

          <ConversationOrderAssistance
            :key="active.id"
            :details-target="assistanceDetailsTarget"
            :details-open="contextOpen && contextTab === 'orders'"
            :conversation-id="active.id"
            :can-manage="canCreateOrder"
            :messages="detail?.messages ?? []"
            :refresh-key="`${active.version}:${liveEvent?.receivedAt ?? ''}:${detail?.messages?.length ?? 0}`"
            @created="orderSuggestedCreated"
            @changed="refreshInbox(true)"
            @evidence="revealOrderEvidence"
            @review="
              contextTab = 'orders';
              toggleContext(true);
            "
          />

          <!-- INBOX-VEZ-03 (RFC 052): the customer's silence or a declared
               loss, decided here. Retomar is the reply itself, below. -->
          <InboxTurnStrip
            ref="turnStrip"
            v-model:reminder-at="reminderAt"
            :silent-notice="silentNotice"
            :lost-notice="lostNotice"
            :loss-blocked-reason="lossBlockedReason"
            :outcome-blocked-reason="outcomeBlockedReason"
            :can-mark-lost="canMarkLost"
            :can-reopen-loss="canReopenLoss"
            :busy="busy"
            :snooze-open="snoozeOpen"
            :reminder-error="reminderError"
            :reminder-bounds="reminderBounds"
            @toggle-snooze="toggleSnooze"
            @close-snooze="closeSnooze"
            @save-reminder="saveReminder"
            @mark-lost="openLostDialog"
            @reopen="openReopenDialog"
          />

          <!-- INBOX-RD-05: the composer appears after takeover (PCX-13).
               Permission and connection states keep their accessible reasons. -->
          <div v-if="!needsTakeover" class="inbox-composer">
            <AudioRecorder
              v-if="!needsTakeover"
              :key="active.id"
              :conversation-id="active.id"
              :expected-version="active.version"
              :drop-target="conversationPane"
              :disabled="
                busy || !replySendable || active.channel === 'site_chat'
              "
              :unavailable="!replySendable"
              :reason-id="
                canReply && personalReplyBlock ? 'reply-line' : 'reply-help'
              "
              @sending-change="mediaSending = $event"
              @sent="mediaSent"
            >
              <template #tools="{ disabled: quoteDisabled, trigger }">
                <ConversationBillingAction
                  v-if="showOrderTools"
                  :key="`billing-${active.id}`"
                  :conversation-id="active.id"
                  :conversation-version="active.version"
                  :destination-label="active.contact?.label || ''"
                  :channel="active.channel"
                  :owner-name="ownedByMe ? '' : ownerLabel"
                  :subjects="subjectState.subjects"
                  :linked-order="active.order"
                  :return-focus="trigger"
                  :disabled="
                    quoteDisabled ||
                    busy ||
                    mediaSending ||
                    !canReply ||
                    active.channel === 'site_chat'
                  "
                  :revision="orderRevision"
                  @sent="billingSent"
                />
                <ConversationShippingQuote
                  v-if="canQuoteShipping"
                  ref="shippingQuote"
                  :key="`shipping-${active.id}`"
                  :conversation-id="active.id"
                  :subjects="subjectState.subjects"
                  :return-focus="trigger"
                  :disabled="
                    quoteDisabled ||
                    busy ||
                    mediaSending ||
                    !canReply ||
                    active.channel === 'site_chat'
                  "
                  :has-draft="Boolean(reply.trim())"
                  :revision="orderRevision"
                  @draft="addShippingDraft"
                />
              </template>
              <template #suggestion="{ recordingActive }">
                <div class="sr-only" role="status">
                  {{
                    replySuggestion && !recordingActive
                      ? 'Sugestão do agente disponível.'
                      : ''
                  }}
                </div>

                <section
                  v-if="replySuggestion && !recordingActive"
                  class="inbox-reply-suggestion"
                  aria-labelledby="inbox-reply-suggestion-title"
                >
                  <div class="inbox-reply-suggestion-copy">
                    <h3 id="inbox-reply-suggestion-title">
                      Sugestão do agente
                    </h3>
                    <button
                      type="button"
                      class="quiet inbox-reply-suggestion-edit"
                      :title="
                        reply.trim()
                          ? 'Acrescentar ao rascunho'
                          : 'Editar no campo'
                      "
                      :disabled="busy || mediaSending"
                      @click="reviewReplySuggestion(true)"
                    >
                      <span class="sr-only">{{
                        reply.trim()
                          ? 'Acrescentar ao rascunho: '
                          : 'Editar no campo: '
                      }}</span>
                      <span>{{ replySuggestion.text }}</span>
                    </button>
                  </div>
                  <div class="inbox-reply-suggestion-actions">
                    <button
                      type="button"
                      class="quiet"
                      aria-label="Enviar sugestão"
                      title="Enviar sugestão"
                      :disabled="busy || mediaSending"
                      :aria-disabled="replySendable ? undefined : 'true'"
                      :aria-describedby="
                        showReplyLine ? 'reply-line' : 'reply-help'
                      "
                      @click="sendReplySuggestion"
                    >
                      <AppIcon name="send" />
                    </button>
                    <button
                      type="button"
                      class="quiet"
                      aria-label="Descartar sugestão"
                      title="Descartar sugestão"
                      :disabled="busy || mediaSending"
                      @click="reviewReplySuggestion(false)"
                    >
                      <AppIcon name="close" />
                    </button>
                  </div>
                </section>
              </template>
              <template #message="{ recordingActive }">
                <form
                  id="inbox-reply-form"
                  class="composer"
                  @submit.prevent="sendReply"
                >
                  <label for="reply" class="sr-only">Responder</label>
                  <textarea
                    id="reply"
                    ref="replyInput"
                    v-model="reply"
                    rows="1"
                    placeholder="Escreva uma mensagem…"
                    maxlength="2000"
                    :disabled="
                      (busy && !textSendingId && !textAccepted) ||
                      mediaSending ||
                      recordingActive
                    "
                    :aria-disabled="canReply ? undefined : 'true'"
                    :readonly="!canReply || sendingHere"
                    :aria-describedby="
                      showReplyLine ? 'reply-help reply-line' : 'reply-help'
                    "
                    @keydown="replyKeydown"
                  ></textarea>
                </form>
              </template>
              <template #help>
                <div
                  class="composer-help"
                  :class="{ 'sr-only': !sendingHere }"
                  role="status"
                >
                  {{ sendingHere ? 'Enviando…' : '' }}
                </div>
                <!-- WAP-09/11: the reply's line or the reason sending is blocked. -->
                <p
                  v-if="canReply && personalReplyBlock"
                  id="reply-line"
                  class="composer-help composer-line-down"
                >
                  <template v-if="personalReplyBlock === 'holder_only'">
                    {{ activeLine?.sendHint }}
                  </template>
                  <template v-else-if="personalReplyBlock === 'send_disabled'">
                    O envio pelo CRM está desativado para esta linha. Você pode
                    preparar a resposta.
                  </template>
                  <template v-else>
                    {{
                      personalReplyBlock === 'reconnect'
                        ? 'Reconecte seu WhatsApp para enviar. Acesse'
                        : 'O envio aguarda a confirmação da conexão. Consulte'
                    }}
                    <RouterLink to="/conta#my-whatsapp-title"
                      >Conta › Meu WhatsApp</RouterLink
                    >.
                  </template>
                </p>
                <p
                  v-else-if="replyLineHint"
                  id="reply-line"
                  class="composer-help"
                  :class="{ 'sr-only': sendingHere }"
                >
                  {{ replyLineHint }}
                </p>
                <p
                  id="reply-help"
                  class="composer-help"
                  :class="{ 'sr-only': canReply }"
                >
                  <template v-if="isTerminal"
                    >A conversa está encerrada.</template
                  >
                  <template v-else-if="!canAct"
                    >Somente o vendedor responsável pode responder.</template
                  >
                  <template v-else-if="!canReply"
                    >Assuma o atendimento antes de responder.</template
                  >
                  <template v-else-if="replySendable && touchInput"
                    >Toque em Enviar resposta para enviar.</template
                  >
                  <template v-else-if="replySendable"
                    >Enter envia · Shift+Enter quebra a linha.</template
                  >
                </p>
              </template>
              <template #send="{ recordingActive }">
                <button
                  type="submit"
                  form="inbox-reply-form"
                  class="primary"
                  aria-label="Enviar resposta"
                  :title="
                    !replySendable || touchInput
                      ? 'Enviar resposta'
                      : 'Enviar resposta · Enter envia; Shift+Enter quebra a linha'
                  "
                  :disabled="
                    busy ||
                    mediaSending ||
                    recordingActive ||
                    (replySendable && !reply.trim())
                  "
                  :aria-disabled="replySendable ? undefined : 'true'"
                  :aria-describedby="
                    canReply
                      ? showReplyLine
                        ? 'reply-line'
                        : undefined
                      : 'reply-help'
                  "
                  @click="replySendable || $event.preventDefault()"
                >
                  <AppIcon name="send" />
                </button>
              </template>
            </AudioRecorder>
          </div>
        </template>
        <div
          v-else-if="detailLoading || awaitingAddress"
          class="loading-state"
          role="status"
        >
          Carregando conversa…
        </div>
        <div v-else-if="failedId" class="empty-list inbox-empty">
          <AppIcon name="alert" />
          <h2 ref="failedTitle" tabindex="-1">A conversa não abriu</h2>
          <button type="button" @click="retryConversation">
            Tentar novamente
          </button>
        </div>
        <div
          v-else-if="!error"
          class="empty-list inbox-empty"
          aria-live="polite"
        >
          <AppIcon name="inbox" />
          <h2 id="inbox-empty-title">Selecione uma conversa</h2>
          <p>O histórico, a resposta e as ações aparecerão aqui.</p>
        </div>
      </section>

      <dialog
        v-if="active"
        ref="contextDialog"
        id="inbox-context"
        class="inbox-context"
        aria-labelledby="inbox-context-title"
        @close="contextOpen = false"
        @click="closeDrawerOnBackdrop"
      >
        <div class="inbox-context-head">
          <h2 id="inbox-context-title" tabindex="-1">Atendimento</h2>
          <button
            type="button"
            class="quiet"
            aria-label="Recolher detalhes"
            @click="toggleContext(false)"
          >
            <AppIcon name="close" />
          </button>
        </div>

        <div
          class="context-tabs"
          role="tablist"
          aria-label="Seções do atendimento"
        >
          <button
            v-for="(tab, index) in CONTEXT_TABS"
            :id="`context-tab-${tab.value}`"
            :key="tab.value"
            :ref="(element) => (contextTabButtons[index] = element)"
            type="button"
            role="tab"
            :aria-controls="`context-panel-${tab.value}`"
            :aria-selected="contextTab === tab.value ? 'true' : 'false'"
            :tabindex="contextTab === tab.value ? 0 : -1"
            @click="contextTab = tab.value"
            @keydown="contextTabKeydown($event, index)"
          >
            {{ tab.label }}
          </button>
        </div>
        <!-- INBOX-RD-08: the order first, then the suggestions, then the
             subjects; the same content as before, in panels. -->
        <div
          v-show="contextTab === 'orders'"
          id="context-panel-orders"
          class="context-panel"
          role="tabpanel"
          aria-labelledby="context-tab-orders"
          tabindex="0"
        >
          <ConversationOrderSummary
            :conversation-id="active.id"
            :order="headerOrder"
            :read-by-id="
              Boolean(headerOrder && headerOrder.id !== active.order?.id)
            "
            :open="contextOpen"
            :revision="orderRevision"
          />
          <div ref="assistanceDetailsTarget" class="context-assistance" />

          <section class="subject-panel" aria-labelledby="subject-panel-title">
            <!-- UXA-04: the seller's words, and what each action changes. -->
            <h3 id="subject-panel-title" ref="subjectHeading" tabindex="-1">
              Assuntos do atendimento
            </h3>
            <p v-if="subjectError" role="alert">{{ subjectError }}</p>
            <p v-if="subjectNotice" role="status">{{ subjectNotice }}</p>
            <p v-if="!subjectState.subjects.length" class="op-hint">
              Ainda não há assunto classificado. As mensagens permanecem no
              histórico.
            </p>
            <ul v-else class="subject-list">
              <li v-for="subject in subjectState.subjects" :key="subject.id">
                <span>{{ subjectLabel(subject) }}</span>
                <strong v-if="subject.isCurrent" class="badge" data-tone="info"
                  ><AppIcon name="info" />Em foco</strong
                >
                <button
                  v-else-if="canClose"
                  type="button"
                  :aria-label="`Usar este: fazer o agente usar ${subjectLabel(subject)}`"
                  :disabled="subjectBusy"
                  @click="subjectCommand('select', subject.id)"
                >
                  Usar este
                </button>
              </li>
            </ul>
            <button
              v-if="canClose"
              type="button"
              class="subject-add-toggle"
              :aria-expanded="subjectActionsOpen"
              aria-controls="subject-add-actions"
              @click="subjectActionsOpen = !subjectActionsOpen"
            >
              Adicionar assunto
            </button>
            <div
              v-if="canClose"
              v-show="subjectActionsOpen"
              id="subject-add-actions"
              class="subject-actions"
            >
              <button
                type="button"
                :disabled="subjectBusy"
                @click="subjectCommand('create')"
              >
                Novo assunto sem pedido
              </button>
              <form
                class="subject-order-search"
                @submit.prevent="loadSubjects(active.id)"
              >
                <label :for="`subject-order-query-${active.id}`">
                  Buscar pedido pelo número
                </label>
                <input
                  :id="`subject-order-query-${active.id}`"
                  v-model="subjectOrderQuery"
                  type="search"
                  maxlength="40"
                  autocomplete="off"
                />
                <button type="submit" :disabled="subjectBusy">Buscar</button>
              </form>
              <label :for="`subject-order-${active.id}`">Vincular pedido</label>
              <select
                :id="`subject-order-${active.id}`"
                v-model="selectedSubjectOrderId"
              >
                <option value="">Selecione um pedido</option>
                <option
                  v-for="order in availableSubjectOrders"
                  :key="order.id"
                  :value="order.id"
                >
                  {{ order.number }} · {{ orderStatusLabel(order.status) }}
                </option>
              </select>
              <button
                type="button"
                :disabled="subjectBusy || !selectedSubjectOrderId"
                @click="subjectCommand('create', selectedSubjectOrderId)"
              >
                Criar assunto do pedido
              </button>
            </div>
            <p v-if="subjectState.ordersHasMore" class="op-hint">
              Há mais pedidos deste cliente. Busque pelo número para localizar o
              pedido desejado.
            </p>
          </section>
        </div>
        <section
          v-show="contextTab === 'summary'"
          id="context-panel-summary"
          class="context-section context-panel"
          role="tabpanel"
          aria-labelledby="context-tab-summary"
          tabindex="0"
        >
          <dl class="context-facts">
            <div>
              <dt>Responsável</dt>
              <dd>{{ ownerLabel }}</dd>
            </div>
            <div>
              <dt>Canal</dt>
              <dd>{{ CHANNEL_LABELS[active.channel] }}</dd>
            </div>
            <div>
              <dt>Atendimento</dt>
              <dd>{{ serviceLabel }}</dd>
            </div>
            <div v-if="active.closureOutcome">
              <dt>Encerramento</dt>
              <dd>
                {{
                  active.closureOutcome === 'concluido'
                    ? 'Atendimento concluído'
                    : 'Sem pedido neste atendimento'
                }}
                · {{ dateTimeBR(active.terminalAt) }}
              </dd>
            </div>
          </dl>
          <details
            v-if="detail?.messages?.some((message) => message.transcript)"
            class="context-transcripts"
          >
            <summary>Transcrições automáticas</summary>
            <div
              v-for="message in detail.messages.filter(
                (entry) => entry.transcript,
              )"
              :key="message.id"
              :data-message-id="message.id"
              class="context-transcript-entry"
            >
              <time :datetime="message.occurredAt">{{
                dateTimeBR(message.occurredAt)
              }}</time>
              <MessageTranscript
                :message-id="message.id"
                :transcript="message.transcript"
              />
            </div>
          </details>
        </section>
      </dialog>
      <dialog
        v-if="active"
        ref="contactDialog"
        class="inbox-context inbox-contact"
        aria-labelledby="contact-drawer-title"
        @close="
          contactController?.abort();
          contactDetail = null;
          renaming = false;
        "
        @click="closeDrawerOnBackdrop"
      >
        <div class="inbox-context-head">
          <h2 id="contact-drawer-title">Cadastro</h2>
          <button
            type="button"
            class="quiet"
            aria-label="Fechar cadastro"
            @click="contactDialog?.close()"
          >
            <AppIcon name="close" />
          </button>
        </div>
        <section class="context-section" aria-labelledby="context-client-title">
          <h3 id="context-client-title" class="sr-only">Dados do contato</h3>
          <p v-if="contactLoading" role="status">Carregando cadastro…</p>
          <div v-if="contactError" role="alert">
            <p>{{ contactError }}</p>
            <button type="button" @click="loadContactDetails">
              Tentar novamente
            </button>
          </div>
          <form v-if="renaming" class="rename-form" @submit.prevent="saveName">
            <label :for="`name-${active.id}`">Nome do contato</label>
            <input
              :id="`name-${active.id}`"
              ref="nameInput"
              v-model="draftName"
              type="text"
              maxlength="120"
              placeholder="Sem nome definido"
            />
            <div v-if="renameConflict" class="inbox-notice" role="alert">
              <p>O nome mudou enquanto você editava. Seu texto foi mantido.</p>
              <p v-if="renameCurrentKnown">
                Nome atual: {{ active.contact.label }}. Cancele e abra a edição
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
          <dl v-else class="context-facts">
            <div>
              <dt>Nome</dt>
              <dd>{{ active.contact.label }}</dd>
            </div>
            <div>
              <dt>Telefone</dt>
              <dd>
                {{
                  formatPhoneNumber(
                    contactDetail?.phone ??
                      active.contact.phone ??
                      (active.channel === 'site_chat'
                        ? null
                        : active.contact.externalId),
                  )
                }}
                <small v-if="active.channel === 'site_chat'"
                  >telefone informado no site</small
                >
              </dd>
            </div>
            <div>
              <dt>E-mail</dt>
              <dd>{{ contactDetail?.email || 'Não informado' }}</dd>
            </div>
            <div v-if="contactDetail?.registration?.city">
              <dt>Cidade</dt>
              <dd>
                {{ contactDetail.registration.city }} ·
                {{ contactDetail.registration.state }}
              </dd>
            </div>
          </dl>
          <div v-if="!renaming" class="inline-actions">
            <button ref="renameTrigger" type="button" @click="openRename">
              Editar nome
            </button>
            <RouterLink
              class="button-link"
              :to="`/clientes/${encodeURIComponent(active.contact.id)}`"
            >
              Ver contato
            </RouterLink>
          </div>
        </section>
      </dialog>
    </div>
    <dialog
      ref="orderConfirmationDialog"
      class="command-dialog"
      aria-labelledby="order-confirmation-title"
      aria-describedby="order-confirmation-description"
      @cancel="orderCreating && $event.preventDefault()"
      @close="cancelManualOrder"
    >
      <form @submit.prevent="confirmManualOrder">
        <h2 id="order-confirmation-title">O cliente confirmou a compra?</h2>
        <p id="order-confirmation-description">
          Crie o pedido somente quando o cliente já tiver confirmado que quer
          fechar esta compra. Pedir orçamento ou informações não é uma
          confirmação. Os dados coletados serão aproveitados no pedido pendente.
        </p>
        <template
          v-if="
            manualOrderConfirmation?.targeted &&
            manualOrderConfirmation.subjectCount
          "
        >
          <label for="order-target">Assunto desta compra</label>
          <select
            id="order-target"
            v-model="manualOrderTarget"
            :disabled="orderCreating"
            required
          >
            <option value="">Selecione um assunto</option>
            <option
              v-for="target in manualOrderConfirmation.targets"
              :key="target.id"
              :value="target.id"
            >
              {{ target.label }}
            </option>
          </select>
          <p v-if="!manualOrderConfirmation.targets.length">
            Crie um novo assunto para esta compra antes de abrir o pedido.
          </p>
        </template>
        <p
          v-if="manualOrderError"
          ref="manualOrderErrorNotice"
          role="alert"
          tabindex="-1"
        >
          {{ manualOrderError }}
        </p>
        <div class="inline-actions">
          <button
            type="button"
            :disabled="orderCreating"
            @click="orderConfirmationDialog?.close()"
          >
            Cancelar
          </button>
          <button
            type="submit"
            class="primary"
            :disabled="
              orderCreating ||
              (manualOrderConfirmation?.targeted &&
                manualOrderConfirmation.subjectCount &&
                !manualOrderTarget)
            "
            :aria-busy="orderCreating ? 'true' : undefined"
          >
            {{
              orderCreating
                ? 'Criando pedido…'
                : 'Cliente confirmou, criar pedido'
            }}
          </button>
        </div>
      </form>
    </dialog>
    <dialog
      ref="closeConfirmationDialog"
      class="command-dialog"
      aria-labelledby="close-confirmation-title"
      aria-describedby="close-confirmation-description"
    >
      <form @submit.prevent="confirmClose">
        <h2 id="close-confirmation-title">Encerrar conversa?</h2>
        <p id="close-confirmation-description">
          Este atendimento será encerrado. Uma nova mensagem do cliente abrirá
          outra conversa, preservando o histórico e os pedidos.
        </p>
        <fieldset>
          <legend>Motivo do encerramento</legend>
          <label>
            <input v-model="closureOutcome" type="radio" value="concluido" />
            Atendimento concluído
          </label>
          <label>
            <input v-model="closureOutcome" type="radio" value="sem_pedido" />
            Sem pedido neste atendimento
          </label>
        </fieldset>
        <p v-if="closeError" role="alert">{{ closeError }}</p>
        <label v-if="hasPendingOrder">
          <input v-model="acknowledgePending" type="checkbox" required />
          Há um pedido pendente. Confirmo que desejo encerrar esta conversa sem
          alterar o pedido.
        </label>
        <div class="inline-actions">
          <button type="button" @click="closeConfirmationDialog?.close()">
            Cancelar
          </button>
          <button type="submit" class="primary" :disabled="busy">
            Encerrar conversa
          </button>
        </div>
      </form>
    </dialog>
    <dialog
      ref="archiveConfirmationDialog"
      class="command-dialog"
      aria-labelledby="archive-confirmation-title"
      aria-describedby="archive-confirmation-description"
    >
      <form @submit.prevent="confirmArchive">
        <h2 id="archive-confirmation-title">Arquivar conversa?</h2>
        <p id="archive-confirmation-description">
          A conversa sairá da Caixa de Entrada, mas não será apagada. Se o
          cliente enviar uma nova mensagem, ela voltará a aparecer.
        </p>
        <div class="inline-actions">
          <button type="button" @click="archiveConfirmationDialog?.close()">
            Cancelar
          </button>
          <button type="submit" class="primary" :disabled="busy">
            Arquivar conversa
          </button>
        </div>
      </form>
    </dialog>
    <!-- INBOX-VEZ-03 / MET-06: a loss is declared with a reason, never
         inferred. Not destructive: a new message reopens it. -->
    <dialog
      ref="lostDialog"
      class="command-dialog lost-dialog"
      aria-labelledby="lost-dialog-title"
      aria-describedby="lost-dialog-description"
      @cancel="busy && $event.preventDefault()"
      @close="clearLostDialogState"
    >
      <form novalidate @submit.prevent="confirmLost">
        <h2 id="lost-dialog-title">Marcar como perdido</h2>
        <p id="lost-dialog-description">
          A conversa sai de Sem retorno. Se o cliente escrever de novo, ela
          volta para Responder.
        </p>
        <fieldset>
          <legend>Motivo da perda</legend>
          <label v-for="reason in LOSS_REASONS" :key="reason.value">
            <input
              v-model="lostReason"
              type="radio"
              name="lost-reason"
              :value="reason.value"
              required
              @change="lostError = ''"
            />
            {{ reason.label }}
          </label>
        </fieldset>
        <template v-if="lostReason === 'outro'">
          <label for="lost-note">Detalhe</label>
          <textarea
            id="lost-note"
            v-model="lostNote"
            rows="2"
            maxlength="140"
            autocomplete="off"
            spellcheck="false"
            required
            aria-describedby="lost-note-hint"
          ></textarea>
          <AppHint id="lost-note-hint"
            >Obrigatório para Outro, até 140 caracteres. Fica fora dos
            relatórios.</AppHint
          >
        </template>
        <p v-if="lostError" role="alert" class="inbox-turn-error">
          {{ lostError }}
        </p>
        <div class="inline-actions">
          <button
            type="button"
            :aria-disabled="busy ? 'true' : undefined"
            @click="!busy && lostDialog?.close()"
          >
            Cancelar
          </button>
          <button
            type="submit"
            class="primary"
            :aria-disabled="busy ? 'true' : undefined"
            :aria-busy="busy ? 'true' : undefined"
          >
            {{ busy ? 'Salvando…' : 'Marcar perdido' }}
          </button>
        </div>
      </form>
    </dialog>
    <!-- D9: reopening corrects a loss that was marked; it asks once. -->
    <dialog
      ref="reopenDialog"
      class="command-dialog reopen-dialog"
      aria-labelledby="reopen-dialog-title"
      aria-describedby="reopen-dialog-description"
      @cancel="busy && $event.preventDefault()"
      @close="clearReopenDialogState"
    >
      <form @submit.prevent="confirmReopen">
        <h2 id="reopen-dialog-title">Corrigir perda?</h2>
        <p id="reopen-dialog-description">
          A conversa deixa de contar como perdida e volta para a aba da vez. Use
          quando a perda foi marcada por engano.
        </p>
        <p v-if="reopenError" role="alert" class="inbox-turn-error">
          {{ reopenError }}
        </p>
        <div class="inline-actions">
          <button
            type="button"
            :aria-disabled="busy ? 'true' : undefined"
            @click="!busy && reopenDialog?.close()"
          >
            Cancelar
          </button>
          <button
            type="submit"
            class="primary"
            :aria-disabled="busy ? 'true' : undefined"
            :aria-busy="busy ? 'true' : undefined"
          >
            {{ busy ? 'Salvando…' : 'Corrigir perda' }}
          </button>
        </div>
      </form>
    </dialog>
  </div>
</template>
