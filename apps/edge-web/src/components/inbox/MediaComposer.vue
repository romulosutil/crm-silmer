<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import { CHAT_DOCUMENT_EXTENSIONS } from '../../../../../modules/shared/src/chat-document-types.js';
import AnchoredPopover from '../AnchoredPopover.vue';
import AppIcon from '../AppIcon.vue';
import { ApiError, commandKey, request } from '../../lib/api-client.js';
import { openDialog } from '../../lib/ui.js';

const props = defineProps({
  conversationId: { type: String, required: true },
  expectedVersion: { type: Number, required: true },
  disabled: { type: Boolean, default: false },
  recording: { type: Object, default: null },
  // INBOX-RD-05: `disabled` for a reason shown beside the field (who may reply)
  // renders aria-disabled: still focusable, described by `reasonId`, inert.
  unavailable: { type: Boolean, default: false },
  reasonId: { type: String, default: '' },
  dropTarget: { type: HTMLElement, default: null },
});
const emit = defineEmits(['sent', 'sending-change', 'recording-dismissed']);
const inputId = useId(),
  actionsId = useId(),
  captionId = useId(),
  statusId = useId(),
  errorId = useId();
const composer = ref(null);
const dropActive = ref(false);
const fileInput = ref(null),
  actionsButton = ref(null),
  captionInput = ref(null),
  sendButton = ref(null);
const previewViewer = ref(null);
const previewExpanded = ref(false);
function openPreview(event) {
  previewExpanded.value = true;
  if (previewViewer.value) openDialog(previewViewer.value, event.currentTarget);
}
function closePreview() {
  previewExpanded.value = false;
  previewViewer.value?.close();
}
const file = ref(/** @type {File|null} */ (null)),
  preview = ref(''),
  kind = ref(''),
  caption = ref('');
const state = ref('empty'),
  error = ref(''),
  mediaId = ref('');
const fileOrigin = ref('attachment');
/** @type {{conversationId:string,expectedVersion:number,uploadKey:string}|null} */ let context =
  null;
/** @type {{key:string,tries:number,body:Record<string,any>}|null} */ let sendAttempt =
  null;
/** @type {AbortController|null} */ let controller = null;
let generation = 0;
// Every received message moves the conversation version (MED-08). The API
// refuses, with 409, an upload or a send still carrying the previous one: these
// record such a refusal until a newer version reaches this component.
let uploadStale = false;
let sendStale = false;
let automaticReloads = 0;
const maxAutomaticReloads = 3;
const captionLength = computed(() => Array.from(caption.value).length);
const busy = computed(() =>
  ['uploading', 'processing', 'sending'].includes(state.value),
);
watch(
  () => state.value === 'sending',
  (sending) => emit('sending-change', sending),
  { immediate: true },
);
const softDisabled = computed(() => props.disabled && props.unavailable);
const actionsOpen = ref(false);
watch(
  () => props.disabled || state.value === 'sending',
  (disabled) => {
    if (disabled) actionsOpen.value = false;
  },
);
function attach() {
  if (props.disabled || state.value === 'sending') return;
  actionsOpen.value = false;
  actionsButton.value?.focus();
  fileInput.value?.click();
}
const sendAllowed = computed(
  () =>
    !props.disabled &&
    !busy.value &&
    state.value === 'ready' &&
    Boolean(mediaId.value) &&
    (kind.value === 'audio' || captionLength.value <= 1024),
);
const status = computed(() =>
  error.value
    ? ''
    : {
        empty: '',
        selected: 'Revise o anexo antes de enviar.',
        uploading: 'Carregando anexo…',
        processing: 'Validando arquivo…',
        ready: 'Pronto para enviar.',
        sending: 'Enviando anexo…',
        rejected: 'Arquivo rejeitado. Remova e escolha outro.',
        blocked: 'Envio recusado. O rascunho foi preservado para revisão.',
        error: 'Não foi possível concluir.',
      }[state.value],
);
const feedbackId = computed(() =>
  error.value ? errorId : status.value ? statusId : undefined,
);
const mimeHints = Object.freeze({
  'image/jpeg': 'image',
  'image/png': 'image',
  'audio/mpeg': 'audio',
  'audio/ogg': 'audio',
  'audio/mp4': 'audio',
  'video/mp4': 'video',
});
const extensionHints = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
});
const documentMimeByExtension = Object.fromEntries(
  Object.entries(CHAT_DOCUMENT_EXTENSIONS).map(([mime, extension]) => [
    extension,
    mime,
  ]),
);
const acceptedTypes = [
  ...Object.keys(extensionHints).map((extension) => `.${extension}`),
  ...Object.values(CHAT_DOCUMENT_EXTENSIONS).map(
    (extension) => `.${extension}`,
  ),
  ...Object.keys(mimeHints),
  ...Object.keys(CHAT_DOCUMENT_EXTENSIONS),
].join(',');
/** @param {File} candidate */
function hint(candidate) {
  const extension = candidate.name.split('.').at(-1)?.toLowerCase();
  // On Windows, .csv can be reported as an Excel workbook by the browser.
  if (Object.hasOwn(documentMimeByExtension, extension))
    return { mime: documentMimeByExtension[extension], kind: 'document' };
  if (Object.hasOwn(CHAT_DOCUMENT_EXTENSIONS, candidate.type))
    return { mime: candidate.type, kind: 'document' };
  const normalized = ['audio/m4a', 'audio/x-m4a'].includes(candidate.type)
    ? 'audio/mp4'
    : candidate.type;
  const mime = Object.hasOwn(mimeHints, normalized)
    ? normalized
    : extensionHints[extension];
  return mime ? { mime, kind: mimeHints[mime] } : null;
}
function cancel() {
  generation++;
  controller?.abort();
  controller = null;
}
function clear() {
  closePreview();
  cancel();
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
  file.value = null;
  kind.value = '';
  caption.value = '';
  mediaId.value = '';
  fileOrigin.value = 'attachment';
  error.value = '';
  state.value = 'empty';
  context = null;
  sendAttempt = null;
  uploadStale = false;
  sendStale = false;
  automaticReloads = 0;
  if (fileInput.value) fileInput.value.value = '';
}
async function remove() {
  clear();
  emit('recording-dismissed');
  await nextTick();
  actionsButton.value?.focus();
}
/** @param {Event} event */
async function selectFile(event) {
  const files = Array.from(
    /** @type {HTMLInputElement} */ (event.target).files ?? [],
  );
  if (props.disabled || state.value === 'sending' || !files.length) return;
  await selectFiles(files);
}

/** @param {File[]} files */
async function selectFiles(files) {
  clear();
  emit('recording-dismissed');
  if (files.length !== 1) {
    error.value = 'Selecione apenas um arquivo.';
    return;
  }
  await selectCandidate(files[0]);
}
const canReceiveFile = computed(() => !props.disabled && !file.value);
watch(canReceiveFile, (allowed) => {
  if (!allowed) dropActive.value = false;
});

/** @param {ClipboardEvent} event */
function pasteImage(event) {
  const files = Array.from(event.clipboardData?.files ?? []).filter(
    (candidate) =>
      candidate.type.startsWith('image/') || hint(candidate)?.kind === 'image',
  );
  if (!files.length || !canReceiveFile.value || event.defaultPrevented) return;

  event.preventDefault();
  void selectFiles(files);
}

/** @param {DragEvent} event */
function dragFile(event) {
  const transfer = event.dataTransfer;
  if (!transfer?.types.includes('Files')) return;

  event.preventDefault();
  transfer.dropEffect = canReceiveFile.value ? 'copy' : 'none';
  dropActive.value = canReceiveFile.value;
}

/** @param {DragEvent} event */
function leaveDropTarget(event) {
  if (
    event.currentTarget instanceof HTMLElement &&
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  )
    return;

  dropActive.value = false;
}

/** @param {DragEvent} event */
function dropFile(event) {
  const files = Array.from(event.dataTransfer?.files ?? []);
  dropActive.value = false;
  if (!files.length) return;

  event.preventDefault();
  if (canReceiveFile.value) void selectFiles(files);
}

watch(
  () => props.dropTarget ?? composer.value,
  (target, _previous, onCleanup) => {
    if (!target) return;

    const events = new AbortController();
    const options = { signal: events.signal };
    target.addEventListener('dragenter', dragFile, options);
    target.addEventListener('dragover', dragFile, options);
    target.addEventListener('dragleave', leaveDropTarget, options);
    target.addEventListener('drop', dropFile, options);
    onCleanup(() => events.abort());
  },
  { immediate: true },
);

/** @param {File} selected @param {string} [origin] */
async function selectCandidate(selected, origin = 'attachment') {
  const actualMime = selected.type.split(';')[0].trim().toLowerCase();
  const declaration =
    origin === 'recording' &&
    ['audio/webm', 'audio/ogg', 'audio/mp4'].includes(actualMime)
      ? { mime: selected.type, kind: 'audio' }
      : hint(selected);
  if (!declaration) {
    error.value = 'Escolha JPG, PNG, PDF, DOC, CSV, XLS, MP3, OGG, M4A ou MP4.';
    return;
  }
  const limit = (declaration.kind === 'image' ? 5 : 16) * 1024 * 1024;
  if (selected.size < 1 || selected.size > limit) {
    error.value = `O arquivo deve ter até ${declaration.kind === 'image' ? 5 : 16} MiB e não pode estar vazio.`;
    return;
  }
  // Browser MIME/extension is only a declaration hint. The worker validates
  // actual bytes, format and codecs before this draft can ever be sent.
  file.value =
    selected.type === declaration.mime
      ? selected
      : new File([selected], selected.name, {
          type: declaration.mime,
          lastModified: selected.lastModified,
        });
  kind.value = declaration.kind;
  fileOrigin.value = origin;
  if (kind.value !== 'document')
    preview.value = URL.createObjectURL(file.value);
  context = {
    conversationId: props.conversationId,
    expectedVersion: props.expectedVersion,
    uploadKey: commandKey(),
  };
  state.value = 'selected';
  await nextTick();
  captionInput.value?.focus();
  void prepare();
}
/** @param {number} token */
function current(token) {
  return (
    token === generation &&
    !props.disabled &&
    context?.conversationId === props.conversationId
  );
}
/** Moves focus only when the focused control went away; never during writing. */
async function restoreFocus() {
  await nextTick();
  if (document.activeElement === document.body) sendButton.value?.focus();
}
/**
 * The version is part of the upload fingerprint, so a newer one needs its own
 * key. An upload never creates a message: repeating it cannot duplicate a send.
 */
function renewUpload() {
  if (
    !uploadStale ||
    !context ||
    mediaId.value ||
    props.expectedVersion <= context.expectedVersion
  )
    return false;
  context = {
    ...context,
    expectedVersion: props.expectedVersion,
    uploadKey: commandKey(),
  };
  return true;
}
/** The refused upload is over; the file stays in memory and goes up again. */
function reloadAutomatically() {
  if (automaticReloads >= maxAutomaticReloads || !renewUpload()) return false;
  automaticReloads++;
  state.value = 'selected';
  void prepare();
  return true;
}
function retryUpload() {
  automaticReloads = 0;
  renewUpload();
  void prepare();
}
/**
 * The API refused this exact command because the conversation moved on, and
 * versions only grow, so its body can no longer be accepted. The next explicit
 * send carries the current version and the SAME media: the API binds a media to
 * a single message, so no late copy of the old command can produce a second one.
 * Never upload the file again from here.
 */
function releaseRefusedSend() {
  if (
    !sendStale ||
    !sendAttempt ||
    props.expectedVersion <= sendAttempt.body.expectedVersion
  )
    return;
  const unconfirmed = sendAttempt.tries > 1;
  sendAttempt = null;
  sendStale = false;
  state.value = 'ready';
  error.value = unconfirmed
    ? 'A conversa mudou e o envio anterior não foi confirmado. Confira no histórico se o anexo já aparece antes de enviar de novo.'
    : 'O anexo não foi enviado porque a conversa mudou. Confira as mensagens novas e envie de novo.';
  void restoreFocus();
}
/** @param {AbortSignal} signal */
function delay(signal) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Cancelado', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve(undefined);
    }, 1000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
/** @param {number} token @param {AbortSignal} signal @param {string} conversationId */
async function poll(token, signal, conversationId) {
  // Local processing permits 340 seconds plus storage/database I/O. Bound the
  // complete polling attempt while preserving the media ID for a later refresh.
  const deadline = Date.now() + 600000;
  const polling = new AbortController();
  const abort = () => polling.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(
    () => polling.abort(new Error('MEDIA_PROCESSING_TIMEOUT')),
    600000,
  );
  try {
    while (current(token)) {
      if (Date.now() > deadline) throw new Error('MEDIA_PROCESSING_TIMEOUT');
      const { data } = await request(
        `/api/v1/conversations/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(mediaId.value)}`,
        { signal: polling.signal },
      );
      if (!current(token)) return;
      if (data.state === 'ready') {
        state.value = 'ready';
        await nextTick();
        // Background validation must not interrupt editing or playback.
        if (
          document.activeElement === document.body ||
          document.activeElement === actionsButton.value
        )
          sendButton.value?.focus();
        return;
      }
      if (['rejected', 'unavailable', 'lost', 'expired'].includes(data.state)) {
        const retryable = /** @type {Record<string, string>} */ ({
          stale_signatures:
            'A verificação de segurança está temporariamente indisponível. Aguarde a atualização do serviço e tente validar novamente.',
          scanner_unavailable:
            'A verificação de segurança está temporariamente indisponível. Tente validar novamente em alguns instantes.',
          storage_unavailable:
            'O armazenamento está temporariamente indisponível. Tente validar novamente em alguns instantes.',
          processing_failed:
            'Não foi possível concluir a validação. Tente validar novamente em alguns instantes.',
        })[data.reason];
        if (data.state === 'unavailable' && typeof retryable === 'string') {
          state.value = 'error';
          error.value = retryable;
          return;
        }
        state.value = 'rejected';
        error.value =
          data.reason === 'invalid_format'
            ? 'Formato inválido. Escolha outro arquivo.'
            : 'Arquivo indisponível. Escolha outro arquivo.';
        return;
      }
      if (!['uploaded', 'processing'].includes(data.state))
        throw new Error('MEDIA_INVALID_STATE');
      state.value = 'processing';
      await delay(polling.signal);
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
async function prepare() {
  if (props.disabled || busy.value || !file.value || !context) return;
  cancel();
  const token = generation;
  controller = new AbortController();
  const signal = controller.signal;
  const captured = context;
  uploadStale = false;
  error.value = '';
  state.value = 'uploading';
  try {
    if (!mediaId.value) {
      const form = new FormData();
      form.set('kind', kind.value);
      form.set('origin', fileOrigin.value);
      form.set('expectedVersion', String(captured.expectedVersion));
      form.set('file', file.value, file.value.name);
      const { data } = await request(
        `/api/v1/conversations/${encodeURIComponent(captured.conversationId)}/media`,
        {
          method: 'POST',
          body: form,
          idempotencyKey: captured.uploadKey,
          signal,
        },
      );
      if (!current(token)) return;
      if (typeof data.mediaId !== 'string' || !data.mediaId)
        throw new Error('MEDIA_INVALID_RESPONSE');
      mediaId.value = data.mediaId;
    }
    await poll(token, signal, captured.conversationId);
  } catch (cause) {
    if (!current(token) || cause?.name === 'AbortError') return;
    const httpStatus = cause instanceof ApiError ? cause.status : null;
    uploadStale =
      !mediaId.value &&
      cause instanceof ApiError &&
      cause.status === 409 &&
      cause.code === 'MEDIA_CONFLICT' &&
      cause.problem.accepted === false;
    if (reloadAutomatically()) return;
    state.value =
      !mediaId.value && [400, 422].includes(httpStatus ?? 0)
        ? 'rejected'
        : 'error';
    error.value =
      {
        400: 'O arquivo não pôde ser carregado. Remova o anexo e selecione o arquivo novamente.',
        401: 'Sua sessão expirou. Entre novamente para anexar o arquivo.',
        403: 'Você não pode anexar arquivos nesta conversa. Verifique o responsável pelo atendimento.',
        404: 'Anexos estão indisponíveis neste ambiente. O arquivo foi preservado.',
        409: mediaId.value
          ? 'O estado do anexo mudou. Use Atualizar validação para conferir.'
          : 'A conversa ou o anexo mudou durante o carregamento. Tente carregar novamente. Se a falha continuar, reabra a conversa e selecione o arquivo.',
        413: 'O arquivo ultrapassa o limite permitido. Escolha um arquivo menor.',
        422: 'O CRM recusou o arquivo antes da validação. Confira se ele abre no seu dispositivo e selecione o arquivo novamente.',
        429: 'Há muitos arquivos sendo carregados. Aguarde um pouco e tente novamente.',
        503: 'O serviço de anexos está temporariamente indisponível. Tente novamente.',
      }[httpStatus ?? 0] ??
      (mediaId.value
        ? 'O arquivo foi carregado, mas a validação ainda não pôde ser consultada. Use Atualizar validação.'
        : 'Não foi possível carregar o arquivo. Use Tentar carregar novamente.');
  } finally {
    if (token === generation) controller = null;
  }
}
async function send() {
  if (!sendAllowed.value || !context) return;
  sendAttempt ??= {
    key: commandKey(),
    tries: 0,
    body: {
      // A validated media is not tied to the version it was uploaded under.
      expectedVersion: props.expectedVersion,
      messageType: kind.value,
      content:
        kind.value === 'audio'
          ? { mediaId: mediaId.value }
          : { mediaId: mediaId.value, caption: caption.value },
      reason: 'Envio humano de anexo',
    },
  };
  cancel();
  const token = generation;
  controller = new AbortController();
  const captured = context,
    attempt = sendAttempt;
  attempt.tries++;
  sendStale = false;
  state.value = 'sending';
  error.value = '';
  try {
    const { data } = await request(
      `/api/v1/conversations/${encodeURIComponent(captured.conversationId)}/messages`,
      {
        method: 'POST',
        body: attempt.body,
        idempotencyKey: attempt.key,
        signal: controller.signal,
      },
    );
    if (!current(token)) return;
    clear();
    emit('sent', data);
    await nextTick();
    actionsButton.value?.focus();
  } catch (cause) {
    if (!current(token) || cause?.name === 'AbortError') return;
    state.value = 'ready';
    error.value =
      'Não foi possível confirmar o envio. Tente novamente para consultar o mesmo envio.';
    if (
      cause instanceof ApiError &&
      cause.problem.accepted === false &&
      cause.code === 'INBOX_SEND_UNCONFIRMED'
    ) {
      error.value =
        'Este anexo já tem um envio sem confirmação. Confira a evidência do envio original no histórico.';
      return;
    }
    if (
      cause instanceof ApiError &&
      cause.problem.accepted === false &&
      cause.code === 'NON_PRODUCTION_CONVERSATION'
    ) {
      error.value =
        'Esta conversa é de teste e não envia mensagens pelo WhatsApp.';
      state.value = 'blocked';
      return;
    }
    // Only the API's explicit refusal contract permits distinguishing a
    // rejected command from an uncertain request. Never render server details.
    if (
      cause instanceof ApiError &&
      cause.problem.accepted === false &&
      [
        'INVALID_REQUEST',
        'INBOX_INVALID',
        'INBOX_FORBIDDEN',
        'FORBIDDEN',
        'INBOX_CONFLICT',
      ].includes(cause.code)
    ) {
      const refusal = /** @type {Record<number, string>} */ ({
        400: 'O anexo ou a legenda foi recusado. Remova o anexo, revise o arquivo e selecione novamente antes de enviar.',
        401: 'Sua sessão expirou. Entre novamente antes de tentar o mesmo envio.',
        403: 'Este envio não é permitido. Verifique o responsável pelo atendimento e a disponibilidade dos anexos antes de tentar novamente.',
        404: 'A conversa ou o serviço de anexos não está disponível. Remova o anexo e confira a conversa antes de selecionar novamente.',
        409: 'A conversa ou o anexo mudou. Remova o anexo, atualize a conversa e selecione novamente antes de enviar.',
        413: 'O arquivo ultrapassa o limite permitido. Remova o anexo e escolha um arquivo menor.',
        422: 'O anexo ou a legenda foi recusado. Remova o anexo, revise o arquivo e selecione novamente antes de enviar.',
        429: 'Há muitos envios em andamento. Aguarde um pouco antes de tentar o mesmo envio.',
      })[cause.status];
      if (refusal) {
        error.value = refusal;
        if ([400, 404, 409, 413, 422].includes(cause.status))
          state.value = 'blocked';
      }
      sendStale = cause.status === 409 && cause.code === 'INBOX_CONFLICT';
      releaseRefusedSend();
    }
  } finally {
    if (token === generation) {
      controller = null;
      if (error.value) void restoreFocus();
    }
  }
}
// A newer version alone is usually another message from the customer: file,
// caption, focus and any attempt in progress stay. When it arrives with the
// reply gone (closed, transferred) the draft has nowhere to go and is dropped.
watch(
  () => [props.conversationId, props.expectedVersion],
  ([conversationId], [previousId]) => {
    if (conversationId !== previousId || props.unavailable) {
      clear();
      return;
    }
    releaseRefusedSend();
    if (!props.disabled && state.value === 'error') reloadAutomatically();
  },
);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      cancel();
      if (busy.value) {
        // An aborted message request can already have committed. Keep its
        // immutable attempt eligible for an explicit idempotent retry.
        state.value = sendAttempt ? 'ready' : 'error';
        error.value = 'Envio indisponível nesta conversa.';
      }
    }
  },
);
onBeforeUnmount(() => clear());
watch(
  () => props.recording,
  async (recording) => {
    if (!recording && fileOrigin.value !== 'recording') return;
    clear();
    if (recording instanceof File)
      await selectCandidate(recording, 'recording');
  },
);
</script>

<template>
  <section
    ref="composer"
    class="media-composer"
    aria-label="Anexar mídia"
    :aria-busy="busy"
    @paste="pasteImage"
  >
    <div v-if="dropActive" class="media-composer__drop" aria-hidden="true">
      <AppIcon name="paperclip" />
      Solte o arquivo para anexar
    </div>
    <input
      :id="inputId"
      ref="fileInput"
      type="file"
      class="media-composer__file-input"
      aria-label="Arquivo para anexar"
      :accept="acceptedTypes"
      :disabled="disabled || state === 'sending'"
      :aria-describedby="feedbackId"
      @change="selectFile"
    />
    <div
      v-if="file"
      class="media-composer__review"
      :class="{ 'media-composer__review--image': kind === 'image' }"
    >
      <div class="media-composer__file-heading">
        <p>
          <span class="media-composer__filename" :title="file.name">{{
            file.name
          }}</span>
          <small>{{ (file.size / 1024 / 1024).toFixed(2) }} MiB</small>
        </p>
        <button
          type="button"
          class="media-composer__remove"
          :disabled="state === 'sending'"
          aria-label="Remover anexo"
          @click="remove"
        >
          <AppIcon name="close" />
        </button>
      </div>
      <template v-if="kind === 'image'">
        <button
          type="button"
          class="media-composer__image"
          aria-label="Ampliar prévia do anexo"
          aria-haspopup="dialog"
          @click="openPreview"
        >
          <img :src="preview" alt="Prévia do anexo" draggable="false" /><span
            aria-hidden="true"
            ><AppIcon name="maximize"
          /></span>
        </button>
        <dialog
          ref="previewViewer"
          class="media-composer__viewer"
          aria-label="Prévia ampliada do anexo"
          @close="previewExpanded = false"
          @click="
            (event) => {
              if (event.target === previewViewer) closePreview();
            }
          "
        >
          <button
            type="button"
            class="media-composer__remove"
            aria-label="Fechar prévia ampliada"
            @click="closePreview"
          >
            <AppIcon name="close" /></button
          ><img
            v-if="previewExpanded"
            :src="preview"
            alt="Prévia ampliada do anexo"
          />
        </dialog>
      </template>
      <audio
        v-else-if="kind === 'audio'"
        :src="preview"
        controls
        preload="metadata"
        aria-label="Prévia do áudio"
      ></audio>
      <video
        v-else-if="kind === 'video'"
        :src="preview"
        controls
        preload="metadata"
        aria-label="Prévia do vídeo"
      ></video>
      <template v-if="kind !== 'audio'">
        <label class="media-composer__sr-only" :for="captionId">Legenda</label>
        <textarea
          :id="captionId"
          ref="captionInput"
          v-model="caption"
          placeholder="Adicione uma legenda…"
          rows="1"
          :disabled="disabled || state === 'sending' || Boolean(sendAttempt)"
          :aria-invalid="captionLength > 1024"
          :aria-describedby="`${captionId}-count`"
        ></textarea>
        <p
          :id="`${captionId}-count`"
          :class="{ 'media-composer__sr-only': captionLength < 900 }"
        >
          {{ captionLength }}/1024 caracteres
        </p>
      </template>
    </div>
    <slot v-if="!file" name="suggestion" />
    <slot name="recording-status" />
    <p v-if="status" :id="statusId" role="status" aria-live="polite">
      {{ status }}
    </p>
    <p v-if="error" :id="errorId" role="alert" class="media-composer__error">
      {{ error }}
    </p>
    <button
      v-if="file && state === 'error' && !sendAttempt"
      type="button"
      class="media-composer__retry"
      :disabled="disabled || busy"
      @click="retryUpload"
    >
      {{ mediaId ? 'Atualizar validação' : 'Tentar carregar novamente' }}
    </button>
    <div class="media-composer__toolbar">
      <button
        ref="actionsButton"
        type="button"
        class="quiet"
        title="Mais opções de mensagem"
        aria-label="Mais opções de mensagem"
        :aria-controls="actionsId"
        :aria-expanded="actionsOpen"
        :disabled="(disabled && !unavailable) || state === 'sending'"
        :aria-disabled="
          softDisabled && state !== 'sending' ? 'true' : undefined
        "
        :aria-describedby="softDisabled && reasonId ? reasonId : feedbackId"
        @click="!disabled && (actionsOpen = !actionsOpen)"
      >
        <AppIcon name="plus" />
      </button>
      <AnchoredPopover
        :id="actionsId"
        v-model:open="actionsOpen"
        :anchor="actionsButton"
        class="media-composer__options"
        label="Mais opções de mensagem"
        role="group"
        align="start"
      >
        <button
          type="button"
          class="quiet"
          :disabled="disabled || state === 'sending'"
          @click="attach"
        >
          <AppIcon name="paperclip" />
          Anexar arquivo
        </button>
        <slot name="tools" :trigger="actionsButton" />
      </AnchoredPopover>
      <div class="media-composer__message">
        <slot v-if="!file" name="message" />
      </div>
      <div class="media-composer__actions">
        <slot name="media-tools" />
        <button
          v-if="file"
          ref="sendButton"
          type="button"
          class="primary"
          :disabled="!sendAllowed"
          :aria-label="
            state === 'blocked'
              ? 'Envio indisponível'
              : sendAttempt
                ? 'Tentar enviar novamente'
                : 'Enviar anexo'
          "
          :title="
            state === 'blocked'
              ? 'Envio indisponível'
              : sendAttempt
                ? 'Tentar enviar novamente'
                : 'Enviar anexo'
          "
          @click="send"
        >
          <AppIcon name="send" />
        </button>
        <slot v-else name="send" />
      </div>
    </div>
    <slot v-if="!file" name="help" />
  </section>
</template>

<style scoped>
.media-composer {
  position: relative;
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.media-composer__review {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}
.media-composer__drop {
  position: absolute;
  z-index: 1;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  color: var(--color-text);
  background: var(--color-surface-active);
  border: 2px dashed var(--color-focus);
  border-radius: var(--radius-md);
  pointer-events: none;
}
.media-composer__review--image {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  align-items: start;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.media-composer__review--image > .media-composer__file-heading,
.media-composer__review--image > textarea,
.media-composer__review--image > p {
  grid-column: 2;
}
.media-composer__review--image > p {
  margin: 0;
}
.media-composer__sr-only {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.media-composer .media-composer__image {
  grid-column: 1;
  grid-row: 1 / span 3;
  position: relative;
  padding: 0;
  inline-size: 100%;
  block-size: clamp(5rem, 22dvh, 9rem);
  overflow: hidden;
  background: var(--color-surface-raised);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-sm);
  cursor: zoom-in;
}
.media-composer__image img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: contain;
}
.media-composer__image span {
  position: absolute;
  inset-inline-end: var(--space-1);
  inset-block-end: var(--space-1);
  display: grid;
  place-items: center;
  inline-size: var(--space-6);
  block-size: var(--space-6);
  color: var(--color-text);
  background: var(--color-surface);
  border-radius: var(--radius-sm);
}
.media-composer__viewer {
  inline-size: min(48rem, calc(100% - var(--space-4)));
  max-block-size: calc(100dvh - var(--space-4));
  margin: auto;
  padding: var(--space-4);
  color: var(--color-text);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
}
.media-composer__viewer::backdrop {
  background: var(--color-overlay);
}
.media-composer__viewer button {
  display: flex;
  margin-inline-start: auto;
  margin-block-end: var(--space-2);
}
.media-composer__viewer img {
  display: block;
  inline-size: 100%;
  max-block-size: 70dvh;
  object-fit: contain;
}
.media-composer__file-input {
  display: none;
}
.media-composer__file-heading,
.media-composer__actions {
  display: flex;
  align-items: center;
}
.media-composer__file-heading {
  gap: var(--space-3);
  justify-content: space-between;
}
.media-composer__file-heading p {
  margin: 0;
  min-width: 0;
}
.media-composer__filename {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.media-composer__file-heading small {
  display: block;
  color: var(--color-text-muted);
}
.media-composer__toolbar {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: var(--space-1);
  align-items: end;
}
.media-composer__actions {
  gap: var(--space-2);
}
.media-composer__retry {
  align-self: flex-start;
}
.media-composer button,
.media-composer :deep(button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-width: var(--target-min);
  min-height: var(--target-min);
  padding: var(--space-2);
}
.media-composer__options :deep(button) {
  inline-size: 100%;
  justify-content: flex-start;
  text-align: start;
}
.media-composer svg,
.media-composer :deep(svg) {
  width: var(--space-4);
  height: var(--space-4);
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}
.media-composer__remove {
  flex-shrink: 0;
}
.media-composer__error {
  margin: 0;
}
.media-composer :deep(.composer) {
  margin: 0;
  padding: 0;
  border: 0;
}
/* Recording leaves little room for the empty field: its hint keeps one line. */
.media-composer :deep(.composer textarea:placeholder-shown),
.media-composer :deep(.composer textarea::placeholder) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.media-composer__review p {
  overflow-wrap: anywhere;
}
img,
video {
  max-width: 100%;
  max-height: 20rem;
  object-fit: contain;
}
audio,
textarea {
  width: 100%;
}
textarea {
  min-height: var(--control-height);
  resize: vertical;
}
@media (max-width: 480px) {
  .media-composer {
    padding: var(--space-3);
  }
}
@media (max-width: 480px) and (min-height: 560px) {
  .media-composer__review--image {
    grid-template-columns: minmax(0, 1fr);
  }
  .media-composer .media-composer__image {
    grid-row: auto;
    block-size: clamp(6rem, 20dvh, 8rem);
  }
  .media-composer__review--image > .media-composer__file-heading,
  .media-composer__review--image > textarea,
  .media-composer__review--image > p {
    grid-column: 1;
  }
}
@media (pointer: coarse) {
  .media-composer button,
  .media-composer :deep(button) {
    min-width: var(--target-min);
    min-height: var(--target-min);
  }
}
</style>
