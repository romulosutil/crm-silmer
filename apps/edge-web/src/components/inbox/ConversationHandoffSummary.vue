<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { commandKey, request } from '../../lib/api-client.js';
import { preferredSellerFirstName } from '../../lib/assistant-context.js';
import {
  handoffPendingReply,
  handoffSummaryLines,
} from '../../lib/handoff-summary.js';

/**
 * INBOX-HANDOFF-01 / AGT-03: what the agent handed over with the conversation
 * (Ficha, Atenção, Dica, the customer's questions), above the history. It is
 * read apart from the conversation, under `handoff.read`, and kept only in
 * memory: no URL, storage or log ever holds it.
 */
const props = defineProps({
  conversationId: { type: String, required: true },
  /** The read model's open handoff (`{id, status}`), or null. */
  handoff: { type: Object, default: null },
  replyRevision: { type: String, default: '' },
});
const emit = defineEmits(['commercial-reply-marked', 'pending-questions']);

const toggle = ref(null);
const summary = ref('');
/** INBOX-HANDOFF-02: the seller the customer asked for, first name only. */
const preferredSeller = ref('');
const loading = ref(false);
const error = ref('');
/** Without `handoff.read` (or with no summary) the section stays out. */
const unavailable = ref(false);
/** INBOX-UX-04: compact initially; commercial warnings stay visible. */
const expanded = ref(false);
const followup = ref(null);
const savingAnswer = ref(false);
const answerError = ref('');
let controller;

const lines = computed(() => handoffSummaryLines(summary.value));
const pendingQuestions = computed(() =>
  (
    lines.value.find((line) => line.key === 'pending-commercial-questions')
      ?.items ?? []
  )
    .map((text, index) => ({ text, index }))
    .filter(({ index }) => !followup.value?.answeredIndexes.includes(index)),
);
watch(
  () => ({
    conversationId: props.conversationId,
    handoffId: props.handoff?.id,
    questions:
      props.handoff?.status === 'accepted' && followup.value && !loading.value
        ? pendingQuestions.value
        : [],
  }),
  (pending) => emit('pending-questions', pending),
  { immediate: true },
);
const pendingReply = computed(() => handoffPendingReply(lines.value));
const pendingLabel = computed(() =>
  props.handoff?.status === 'pending' ? 'A responder' : 'Na transferência',
);
const collected = computed(
  () => lines.value.find((line) => line.label === 'Ficha')?.text ?? '',
);
const warnings = computed(() =>
  lines.value.filter((line) => line.tone === 'warning'),
);
const title = computed(() => {
  if (pendingQuestions.value.length) return pendingLabel.value;
  if (pendingReply.value && !followup.value) {
    return pendingLabel.value + ': ' + pendingReply.value;
  }
  if (collected.value) return 'Dados coletados · ' + collected.value;
  return 'Resumo da transferência';
});
const bodyId = computed(() => `handoff-summary-${props.conversationId}`);
const visible = computed(
  () =>
    Boolean(props.handoff) &&
    !unavailable.value &&
    (loading.value ||
      Boolean(error.value) ||
      Boolean(preferredSeller.value) ||
      lines.value.length > 0),
);

async function load() {
  controller?.abort();
  if (!props.handoff) {
    loading.value = false;
    return;
  }
  const own = new AbortController();
  controller = own;
  loading.value = true;
  try {
    const response = await request(
      `/api/v1/inbox/conversations/${encodeURIComponent(props.conversationId)}/handoff`,
      { signal: own.signal },
    );
    if (own !== controller) return;
    const handoff = response.data?.handoff ?? null;
    summary.value = handoff?.summary ?? '';
    followup.value = handoff?.commercialFollowup ?? null;
    // INBOX-HANDOFF-02: `preferred_seller` sits beside `handoff` in the
    // answer (the API client keeps the keys as sent).
    preferredSeller.value = handoff
      ? preferredSellerFirstName(response.data)
      : '';
    unavailable.value = !handoff;
    error.value = '';
  } catch (cause) {
    if (own !== controller || /** @type {any} */ (cause)?.name === 'AbortError')
      return;
    summary.value = '';
    followup.value = null;
    preferredSeller.value = '';
    // No permission, or nothing to show: the conversation reads as before.
    const status = /** @type {any} */ (cause)?.status;
    unavailable.value = status === 403 || status === 404;
    error.value = unavailable.value
      ? ''
      : 'Não foi possível carregar o resumo da transferência.';
  } finally {
    if (own === controller) loading.value = false;
  }
}

/** @param {number} index */
async function markAnswered(index) {
  const handoffId = props.handoff?.id;
  const messageId = followup.value?.replyMessageId;
  if (!handoffId || !messageId || savingAnswer.value) return;
  savingAnswer.value = true;
  answerError.value = '';
  try {
    const { data } = await request(
      `/api/v1/handoffs/${encodeURIComponent(handoffId)}/commercial-answers`,
      {
        method: 'POST',
        body: { index, messageId },
        idempotencyKey: commandKey(),
      },
    );
    if (props.handoff?.id !== handoffId) return;
    if (followup.value)
      followup.value = {
        ...followup.value,
        answeredIndexes: data.answeredIndexes,
      };
    emit('commercial-reply-marked');
    await nextTick();
    toggle.value?.focus();
  } catch {
    if (props.handoff?.id === handoffId)
      answerError.value = 'Não foi possível marcar a pergunta como respondida.';
  } finally {
    savingAnswer.value = false;
  }
}

/** The retry button leaves with the error; focus waits on the toggle. */
async function retry() {
  await load();
  await nextTick();
  toggle.value?.focus();
}

watch(
  () => [props.conversationId, props.handoff?.id],
  () => {
    // Another conversation or handoff never shows the summary before it.
    summary.value = '';
    preferredSeller.value = '';
    followup.value = null;
    answerError.value = '';
    error.value = '';
    unavailable.value = false;
    expanded.value = false;
    void load();
  },
  { immediate: true },
);
watch(
  () => [props.handoff?.status, props.replyRevision],
  () => {
    if (props.handoff?.status === 'accepted') void load();
  },
);
onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <section
    v-if="visible"
    class="handoff-summary"
    :aria-labelledby="`${bodyId}-title`"
    :aria-busy="loading ? 'true' : undefined"
  >
    <h3 :id="`${bodyId}-title`" class="handoff-summary-title">
      <button
        ref="toggle"
        type="button"
        class="quiet"
        :aria-label="
          title === 'Resumo da transferência'
            ? title
            : `Resumo da transferência · ${title}`
        "
        :aria-expanded="expanded ? 'true' : 'false'"
        :aria-controls="bodyId"
        @click="expanded = !expanded"
      >
        <AppIcon name="transfer" class="handoff-summary-icon" />
        <span
          :class="{
            'handoff-pending-reply': pendingQuestions.length || pendingReply,
          }"
          >{{ title }}</span
        >
        <AppIcon name="chevron-down" />
      </button>
    </h3>
    <p v-if="followup?.replyMessageId && pendingQuestions.length">
      Marque as perguntas respondidas pela última mensagem confirmada.
    </p>
    <ul
      v-if="(!expanded || followup) && pendingQuestions.length"
      class="handoff-summary-questions handoff-summary-pending"
      :aria-label="pendingLabel"
    >
      <li v-for="question in pendingQuestions" :key="question.index">
        <span>{{ question.text }}</span>
        <button
          v-if="followup?.replyMessageId"
          type="button"
          class="quiet"
          :disabled="savingAnswer"
          :aria-label="`Marcar como respondida: ${question.text}`"
          @click="markAnswered(question.index)"
        >
          Marcar como respondida
        </button>
      </li>
    </ul>
    <p v-if="answerError" role="alert" class="handoff-summary-error">
      {{ answerError }}
    </p>
    <div
      v-if="!expanded && (preferredSeller || warnings.length || error)"
      class="handoff-summary-preview"
      tabindex="0"
      role="group"
      aria-label="Avisos da transferência"
    >
      <p v-if="preferredSeller">
        <strong>Cliente pediu:</strong> {{ preferredSeller }}
      </p>
      <p
        v-for="line in warnings"
        :key="line.key"
        class="handoff-summary-warning"
      >
        <strong>{{ line.label }}:</strong> {{ line.text }}
      </p>
      <div v-if="error" class="handoff-summary-error">
        <p role="status">{{ error }}</p>
        <button type="button" @click="retry">Tentar novamente</button>
      </div>
    </div>
    <!-- A scrollable summary must be reachable by keyboard (WCAG 2.1.1). -->
    <div
      :id="bodyId"
      class="handoff-summary-body"
      :hidden="!expanded"
      tabindex="0"
      :aria-labelledby="`${bodyId}-title`"
    >
      <p v-if="loading" class="op-hint">Carregando resumo…</p>
      <div v-else-if="error" class="handoff-summary-error">
        <p>{{ error }}</p>
        <button type="button" @click="retry">Tentar novamente</button>
      </div>
      <p v-if="!loading && !error && collected" class="op-hint">
        Pré-ficha coletada pelo agente. O pedido ainda precisa de revisão
        humana.
      </p>
      <ul v-if="!loading && !error" class="handoff-summary-lines">
        <li v-if="preferredSeller" data-tone="info">
          <strong>Cliente pediu:</strong>{{ ' ' }}{{ preferredSeller }}
        </li>
        <li
          v-for="line in lines"
          :key="line.key"
          :data-tone="line.tone || undefined"
        >
          <template v-if="line.label">
            <strong
              >{{
                line.label === 'Ficha' ? 'Dados coletados' : line.label
              }}:</strong
            >{{ ' ' }}
          </template>
          <template v-if="line.items.length">
            <ul class="handoff-summary-questions">
              <li v-for="(item, index) in line.items" :key="index">
                {{ item }}
              </li>
            </ul>
          </template>
          <template v-else>{{ line.text }}</template>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.handoff-summary {
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-block-size: var(--target-min);
  max-block-size: 30%;
  margin: 0;
  border: 0;
  border-block-end: 1px solid var(--color-border-subtle);
  border-radius: 0;
  background: var(--color-surface);
}
.handoff-summary-title {
  flex: none;
}
.handoff-summary-title button {
  min-block-size: var(--target-min);
  padding: var(--space-1) var(--space-4);
  font-weight: 500;
  color: var(--color-text);
}
.handoff-summary-title .handoff-summary-icon {
  flex: none;
  inline-size: var(--space-4);
  block-size: var(--space-4);
  margin: 0;
  color: var(--color-text-muted);
  transform: none;
}
.handoff-summary-title button span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.handoff-summary-title button .handoff-pending-reply {
  white-space: normal;
  overflow-wrap: anywhere;
  font-weight: 600;
}
.handoff-summary-preview {
  flex: 0 1 auto;
  min-block-size: 0;
  max-block-size: none;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding: 0 var(--space-4) var(--space-2);
  font-size: var(--text-sm);
}
.handoff-summary-preview p {
  margin: var(--space-1) 0;
  overflow-wrap: anywhere;
}
.handoff-summary-warning {
  color: var(--status-warning-text);
  padding-inline-start: var(--space-2);
  border-inline-start: 2px solid var(--status-warning-text);
}
.handoff-summary-body {
  flex: 0 1 auto;
  min-block-size: 0;
  max-block-size: none;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding-inline: var(--space-4);
}
.handoff-summary-lines > li[data-tone='info'] {
  padding-block: 0;
  background: transparent;
  color: var(--color-text);
}
@media (max-width: 768px) {
  .handoff-summary-title button,
  .handoff-summary-body {
    padding-inline: var(--space-3);
  }
  .handoff-summary-preview {
    padding-inline: var(--space-3);
  }
}
</style>
