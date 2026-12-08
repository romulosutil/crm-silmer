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
import { useRouter } from 'vue-router';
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
// WAP-22: first-message drafts and their pending attempt, per contact, only in
// this view's memory. A new epoch remounts the composer: reads and the
// command are aborted and a late answer can neither show nor navigate.
/** @type {Map<string, {text?: string, attempt?: unknown, uncertain?: boolean}>} */
const firstMessageDrafts = new Map();
const firstMessageEpoch = ref(0);

const filtered = computed(() => contacts.value);
const selected = computed(() => detail.value?.contact ?? null);

async function onClientCreated(id) {
  await router.push(`/meus-clientes/${encodeURIComponent(id)}`);
  await loadContacts();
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

function openContact(contact, event) {
  if (event.target?.closest?.('a, button, input, select, textarea')) return;
  void router.push(
    `${props.mine ? '/meus-clientes' : '/clientes'}/${encodeURIComponent(contact.id)}`,
  );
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

/** @param {boolean} [silent] */
async function loadContacts(silent = false) {
  listController?.abort();
  appendController?.abort();
  appendController = undefined;
  loadingMore.value = false;
  const currentController = new AbortController();
  listController = currentController;
  if (!silent) {
    loading.value = true;
    error.value = '';
  } else refreshing.value = true;
  try {
    const needle = query.value.trim();
    const response = await requestContacts(
      needle,
      creationOrigin.value,
      currentController.signal,
    );
    if (
      listController !== currentController ||
      currentController.signal.aborted
    )
      return;
    creationOriginEnabled.value = response.data.creationOriginEnabled === true;
    if (!creationOriginEnabled.value && creationOrigin.value) {
      creationOrigin.value = '';
      return;
    }
    contacts.value = response.data.items;
    totalCount.value = response.data.totalCount;
    nextCursor.value = response.data.nextCursor;
    hasLoadedContacts.value = true;
    portfolioUnavailable.value = false;
    error.value = '';
    const id =
      props.selectedId ||
      contacts.value.find((contact) => contact.id === selected.value?.id)?.id ||
      contacts.value[0]?.id;
    if (id) await loadContact(id, silent);
    else detail.value = null;
  } catch (cause) {
    if (listController === currentController && resetUnavailableOrigin(cause))
      return;
    if (
      props.mine &&
      listController === currentController &&
      Number(cause?.status) === 403
    ) {
      portfolioUnavailable.value = true;
      contacts.value = [];
      detail.value = null;
      error.value = '';
      return;
    }
    if (listController === currentController && cause?.name !== 'AbortError') {
      error.value = hasLoadedContacts.value
        ? 'Não foi possível atualizar os clientes. Os dados exibidos podem estar desatualizados.'
        : 'Não foi possível carregar os clientes.';
    }
  } finally {
    if (listController === currentController) {
      loading.value = false;
      refreshing.value = false;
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
  if (!silent) {
    detailLoading.value = true;
    error.value = '';
  }
  try {
    const response = await request(
      `/api/v1/contacts/${encodeURIComponent(id)}`,
      {
        signal: currentController.signal,
      },
    );
    if (
      detailController !== currentController ||
      currentController.signal.aborted
    )
      return;
    detail.value = response.data;
    error.value = '';
  } catch (cause) {
    if (
      detailController === currentController &&
      cause?.name !== 'AbortError'
    ) {
      if ([403, 404].includes(Number(cause?.status))) {
        clearPrivateContact(id);
        error.value = 'Este cliente não está disponível para seu acesso.';
        return;
      }
      error.value =
        silent && detail.value
          ? 'Não foi possível atualizar este cliente. Os dados exibidos podem estar desatualizados.'
          : 'Não foi possível carregar o contato selecionado.';
      if (!silent) detail.value = null;
    }
  } finally {
    if (detailController === currentController) detailLoading.value = false;
  }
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
    if ([403, 404].includes(Number(cause?.status))) {
      clearPrivateContact(contactId);
      error.value = 'Este cliente não está disponível para seu acesso.';
    } else renameCurrentKnown.value = false;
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

/** WAP-T02-07: revoke every cached projection before any asynchronous reread. */
/** @param {string|null} [lostContactId] */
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
      document.activeElement === document.body &&
      (hadPrivateContent || (focused && !focused.isConnected))
    )
      searchInput.value?.focus({ preventScroll: true });
  });
}

/** @param {string} [contactId] */
function contactUnavailable(contactId = selected.value?.id) {
  clearPrivateContact(contactId);
  error.value = 'Este cliente não está disponível para seu acesso.';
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
  (id) => {
    firstMessageEpoch.value++;
    if (id && id !== renameBase.value?.contactId) {
      renaming.value = false;
      renameBase.value = null;
      renameConflict.value = false;
    }
    if (id && id !== selected.value?.id) void loadContact(id);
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
      firstMessageDrafts.clear();
      clearPrivateContact();
    } else if (event.type === 'inbox.contact.changed')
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
  () => {
    firstMessageDrafts.clear();
    firstMessageEpoch.value++;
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
        <template v-else
          >{{ filtered.length }} exibidos · {{ totalCount }} contatos</template
        >
      </p>
    </div>

    <div v-if="error && hasLoadedContacts" role="alert" class="audit-note">
      <p>{{ error }}</p>
      <button type="button" :disabled="refreshing" @click="loadContacts(true)">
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
    <div v-else class="clients-layout">
      <section class="surface list-panel" aria-labelledby="portfolio-title">
        <div class="panel-head">
          <h2 id="portfolio-title">Lista de clientes</h2>
          <p>Ordenados pela atualização cadastral</p>
        </div>
        <p v-if="filtered.length" class="table-scroll-hint">
          Deslize a tabela para ver todas as colunas.
        </p>
        <div
          v-if="filtered.length"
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
                :data-selected="selected?.id === contact.id"
                @click="openContact(contact, $event)"
              >
                <td>
                  <RouterLink
                    class="row-link"
                    :to="`${mine ? '/meus-clientes' : '/clientes'}/${encodeURIComponent(contact.id)}`"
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
        <div v-else class="empty-list">
          <h3>Nenhum contato encontrado</h3>
          <p>Revise a busca e os filtros informados.</p>
        </div>
        <button
          v-if="nextCursor"
          type="button"
          :disabled="loadingMore"
          @click="loadMoreContacts"
        >
          {{ loadingMore ? 'Carregando…' : 'Carregar mais clientes' }}
        </button>
      </section>

      <section
        v-if="selected"
        class="surface"
        :aria-labelledby="`client-${selected.id}`"
      >
        <div class="client-head">
          <form v-if="renaming" class="rename-form" @submit.prevent="saveName">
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
              <p>O nome mudou enquanto você editava. Seu texto foi mantido.</p>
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
              <h2 :id="`client-${selected.id}`">{{ selected.label }}</h2>
              <button
                ref="renameTrigger"
                type="button"
                class="link-button"
                @click="openRename"
              >
                Editar nome
              </button>
            </div>
            <button
              v-if="!mine && sessionUser?.functionName === 'Vendedor'"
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
            aparecem para outras pessoas vinculadas; conversas e pedidos mantêm
            suas próprias permissões.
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

          <ClientOrders v-if="mine" :key="selected.id" :contact="selected" />

          <ClientFirstMessage
            v-if="mine"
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
