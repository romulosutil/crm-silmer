<script setup>
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { brand } from '../brand/index.js';
import { ApiError, commandKey, request } from '../lib/api-client.js';
import { openDialog } from '../lib/ui.js';

const props = defineProps({
  announce: { type: Function, required: true },
  session: { type: Object, required: true },
  showError: { type: Function, required: true },
});
const liveEvent = inject('liveEvent', ref(null));
const liveConnection = inject('liveConnection', ref('indisponível'));
// Pesquisa UX 2026-10-15, achado 6: the shell's visible notice; without a
// shell (tests of the view alone) the screen-reader announcement remains.
const notify = inject(
  'notify',
  /** @param {string} message */ (message) => props.announce(message),
);

const CREATE_REASON = 'Conta criada pelo administrador comercial';
const UPDATE_REASON = 'Conta atualizada pelo administrador comercial';
const DELETE_REASON =
  'Conta sem histórico excluída pelo administrador comercial';

const SKELETON_ROWS = 5;
const heading = ref(null);
const listHeading = ref(null);
const users = ref([]);
const loading = ref(true);
const loaded = ref(false);
const loadError = ref('');
const busy = ref(false);
/** Credentials of the account just created, kept only until the panel closes. */
const handover = ref(null);
const editing = ref(null);
const editDialog = ref(null);
const editNotice = ref(null);
const editError = ref('');
const keepEditing = ref(null);
/** What leaves the edit dialog once the typed changes are discarded.
 * @type {import('vue').Ref<''|'close'|'disable'>} */
const discarding = ref('');
const draft = reactive({
  accessType: 'seller',
  email: '',
  name: '',
  olistEnabled: false,
  password: '',
});
let pressedOnBackdrop = false;
const copied = ref(false);
const confirmingDelete = ref(null);
const confirmingDisable = ref(null);
const disableCancel = ref(null);
/** @type {HTMLElement|null} */
let disableTrigger = null;
const deleteCancel = ref(null);
const deleteTrigger = ref(null);
const actionMenu = ref(null);
const actionMenuFor = ref(null);
const actionMenuPosition = ref({ left: 0, top: 0 });
const actionMenuTrigger = ref(null);
const interactionBlocked = computed(
  () =>
    busy.value ||
    Boolean(
      editing.value ||
      confirmingDelete.value ||
      confirmingDisable.value ||
      actionMenuFor.value,
    ),
);
let fallbackTimer = 0;
let pendingLiveRefresh = false;

const currentUser = computed(() => props.session.user ?? props.session);
const isAdmin = computed(() =>
  (currentUser.value.capabilities ?? []).includes('COMMERCIAL_ADMIN'),
);
const activeCount = computed(
  () => users.value.filter((user) => !user.disabledAt).length,
);

const markdown = computed(() => {
  if (!handover.value) return '';
  return [
    `**Acesso ao ${brand.productName}**`,
    '',
    `- Nome: ${handover.value.name}`,
    `- E-mail: ${handover.value.email}`,
    `- Senha: ${handover.value.password}`,
    `- Entrar em: ${globalThis.location.origin}`,
  ].join('\n');
});

onMounted(async () => {
  heading.value?.focus();
  globalThis.document.addEventListener('pointerdown', closeActionMenuOnOutside);
  globalThis.addEventListener('keydown', closeActionMenuOnEscape);
  globalThis.addEventListener('resize', closeActionMenu);
  await load();
  fallbackTimer = globalThis.setInterval(() => {
    if (
      liveConnection.value !== 'conectado' &&
      globalThis.document.visibilityState === 'visible'
    )
      queueLiveRefresh();
  }, 30_000);
});

onBeforeUnmount(() => {
  globalThis.document.removeEventListener(
    'pointerdown',
    closeActionMenuOnOutside,
  );
  globalThis.removeEventListener('keydown', closeActionMenuOnEscape);
  globalThis.removeEventListener('resize', closeActionMenu);
  if (fallbackTimer) globalThis.clearInterval(fallbackTimer);
});

// SH-10: a failed read says so in the list's own region, with the way to try
// again; it is never an empty list with "0 contas". A list already read stays.
async function load(silent = false) {
  if (!silent) loading.value = true;
  try {
    const response = await request('/api/v1/users');
    users.value = response.data.users ?? [];
    loaded.value = true;
    loadError.value = '';
  } catch {
    if (!silent)
      loadError.value = loaded.value
        ? 'Não foi possível atualizar as contas. A lista pode estar desatualizada.'
        : 'Não foi possível carregar as contas.';
  } finally {
    if (!silent) loading.value = false;
  }
}

async function retryLoad() {
  if (loading.value) return;
  await load();
  if (loadError.value) return;
  await nextTick();
  listHeading.value?.focus();
}

function flushLiveRefresh() {
  if (!pendingLiveRefresh || interactionBlocked.value) return;
  pendingLiveRefresh = false;
  void load(true);
}

function queueLiveRefresh() {
  pendingLiveRefresh = true;
  flushLiveRefresh();
}

watch(liveEvent, (event) => {
  if (event?.reset || event?.type === 'identity.user.changed')
    queueLiveRefresh();
});

watch(interactionBlocked, (blocked) => {
  if (!blocked) flushLiveRefresh();
});

/** @param {SubmitEvent} event */
async function submitCreate(event) {
  const form = /** @type {HTMLFormElement} */ (event.currentTarget);
  const values = formValues(form);
  props.showError('');
  busy.value = true;
  try {
    await request('/api/v1/users', {
      method: 'POST',
      idempotencyKey: commandKey(),
      body: {
        email: values.email,
        name: values.name,
        password: values.password,
        accessType: values.accessType,
        olistEnabled: values.olistEnabled === 'on',
        reason: CREATE_REASON,
      },
    });
    // The password never comes back from the API, so the block is built from
    // what the administrator typed, before the form is cleared.
    handover.value = {
      email: values.email,
      name: values.name,
      password: values.password,
    };
    copied.value = false;
    form.reset();
    await load();
    props.announce(`Conta de ${values.name} criada.`);
  } catch (error) {
    props.showError(publicMessage(error));
  } finally {
    busy.value = false;
  }
}

/** Only what the person changed: what is sent, and what would be lost. */
function editChanges() {
  const target = editing.value;
  /** @type {Record<string, string | boolean | number>} */
  const changes = {};
  if (!target) return changes;
  if (draft.name !== target.name) changes.name = draft.name;
  if (draft.email !== target.email) changes.email = draft.email;
  if (draft.password !== '') changes.password = draft.password;
  if (draft.accessType !== accessType(target))
    changes.accessType = draft.accessType;
  if (draft.olistEnabled !== (target.olistEnabled === true)) {
    changes.olistEnabled = draft.olistEnabled;
    changes.expectedOlistAuthorizationVersion =
      target.olistAuthorizationVersion ?? 0;
  }
  return changes;
}

async function submitEdit() {
  const target = editing.value;
  if (!target || busy.value) return;
  const changes = editChanges();
  if (!Object.keys(changes).length) return closeEdit();
  const { name } = draft;
  editError.value = '';
  busy.value = true;
  try {
    await request(`/api/v1/users/${encodeURIComponent(target.id)}`, {
      method: 'PATCH',
      idempotencyKey: commandKey(),
      body: { reason: UPDATE_REASON, ...changes },
    });
    await closeEdit();
    await load();
    props.announce(`Conta de ${name} atualizada.`);
  } catch (error) {
    // The shell's notice sits behind an open modal: the reason shows here,
    // with everything typed kept.
    editError.value = publicMessage(error);
    await nextTick();
    editNotice.value?.focus();
  } finally {
    busy.value = false;
  }
}

/** @param {Record<string, any>} user @param {boolean} disabled */
async function changeDisabled(user, disabled) {
  closeActionMenu();
  props.showError('');
  busy.value = true;
  let changed = false;
  try {
    await request(
      `/api/v1/users/${encodeURIComponent(user.id)}/${
        disabled ? 'disable' : 'enable'
      }`,
      {
        method: 'POST',
        idempotencyKey: commandKey(),
        body: { reason: UPDATE_REASON },
      },
    );
    await load();
    changed = true;
    if (disabled) {
      notify(`Conta de ${user.name} desativada.`, {
        actionLabel: 'Desfazer',
        onAction: () => changeDisabled(user, false),
      });
    } else {
      notify(`Conta de ${user.name} reativada.`);
    }
  } catch (error) {
    props.showError(publicMessage(error));
  } finally {
    busy.value = false;
  }
  return changed;
}

/** @param {Record<string, any>} user */
function rowTrigger(user) {
  return /** @type {HTMLElement|null} */ (
    globalThis.document.querySelector(
      `[aria-controls="user-actions-${globalThis.CSS.escape(user.id)}"]`,
    )
  );
}

/**
 * Pesquisa UX 2026-10-15, achado 6: disabling locks a person out at once,
 * so it is confirmed first. From the edit dialog the confirmation replaces
 * it — never a dialog over a dialog.
 *
 * @param {Record<string, any>} user
 */
function requestDisable(user) {
  disableTrigger = actionMenuTrigger.value ?? rowTrigger(user);
  closeActionMenu();
  props.showError('');
  confirmingDisable.value = user;
}

function cancelDisable() {
  confirmingDisable.value = null;
  nextTick(() => disableTrigger?.focus());
}

async function confirmDisable() {
  const user = confirmingDisable.value;
  if (!user) return;
  const changed = await changeDisabled(user, true);
  if (!changed) return;
  confirmingDisable.value = null;
  await nextTick();
  (rowTrigger(user) ?? disableTrigger)?.focus();
}

watch(confirmingDisable, async (user) => {
  if (!user) return;
  await nextTick();
  disableCancel.value?.focus();
});

/** @param {Record<string, any>} user */
function requestDelete(user) {
  deleteTrigger.value = actionMenuTrigger.value;
  closeActionMenu();
  confirmingDelete.value = user;
}

function cancelDelete() {
  confirmingDelete.value = null;
  nextTick(() => deleteTrigger.value?.focus());
}

async function deleteUser() {
  const user = confirmingDelete.value;
  if (!user) return;
  props.showError('');
  busy.value = true;
  try {
    await request(`/api/v1/users/${encodeURIComponent(user.id)}`, {
      method: 'DELETE',
      idempotencyKey: commandKey(),
      body: { reason: DELETE_REASON },
    });
    await load();
    confirmingDelete.value = null;
    props.announce(`Conta de ${user.name} excluída.`);
    await nextTick();
    listHeading.value?.focus();
  } catch (error) {
    props.showError(publicMessage(error));
  } finally {
    busy.value = false;
  }
}

watch(confirmingDelete, async (user) => {
  if (!user) return;
  await nextTick();
  deleteCancel.value?.focus();
});

async function copyMarkdown() {
  try {
    await globalThis.navigator.clipboard.writeText(markdown.value);
    copied.value = true;
    props.announce('Bloco copiado.');
  } catch {
    copied.value = false;
    props.showError('Não foi possível copiar. Selecione o texto manualmente.');
  }
}

/** @param {Record<string, any>} user */
async function startEdit(user) {
  const trigger = actionMenuTrigger.value ?? rowTrigger(user);
  closeActionMenu();
  props.showError('');
  Object.assign(draft, {
    accessType: accessType(user),
    email: user.email,
    name: user.name,
    olistEnabled: user.olistEnabled === true,
    password: '',
  });
  editError.value = '';
  discarding.value = '';
  editing.value = user;
  await nextTick();
  openDialog(editDialog.value, trigger);
}

/** Resolves once the dialog closed and the focus is back on the trigger. */
function closeEdit() {
  return /** @type {Promise<void>} */ (
    new Promise((resolve) => {
      const dialog = editDialog.value;
      if (!dialog?.open) return resolve();
      dialog.addEventListener('close', () => resolve(), { once: true });
      dialog.close();
    })
  );
}

/** SH-10: Esc, the backdrop, "Cancelar" and "Desativar conta" all leave
 * through here; what was typed is only lost after a second, explicit yes.
 * @param {'close'|'disable'} next */
async function leaveEdit(next) {
  if (busy.value) return;
  if (discarding.value === '' && Object.keys(editChanges()).length) {
    discarding.value = next;
    await nextTick();
    keepEditing.value?.focus();
    return;
  }
  const user = editing.value;
  await closeEdit();
  // The confirmation replaces the dialog, never sits on top of it.
  if (next === 'disable') requestDisable(user);
}

async function keepEdit() {
  discarding.value = '';
  await nextTick();
  editDialog.value?.querySelector('input')?.focus();
}

// Handled on the key, not only on `cancel`: a second Esc in a row closes a
// native dialog without asking again.
function escapeEdit() {
  if (discarding.value) void keepEdit();
  else void leaveEdit('close');
}

// Only a press and a release both on the backdrop: dragging a text selection
// out of a field must not close the dialog.
/** @param {PointerEvent} event */
function pressedEdit(event) {
  pressedOnBackdrop = event.target === editDialog.value;
}
/** @param {MouseEvent} event */
function releasedEdit(event) {
  if (
    pressedOnBackdrop &&
    event.target === editDialog.value &&
    !discarding.value
  )
    void leaveEdit('close');
  pressedOnBackdrop = false;
}

/** @param {Record<string, any>} user @param {MouseEvent} event */
async function toggleActionMenu(user, event) {
  if (actionMenuFor.value?.id === user.id) {
    closeActionMenu();
    return;
  }

  const trigger = /** @type {HTMLElement} */ (event.currentTarget);
  const bounds = trigger.getBoundingClientRect();
  const menuWidth = 160;
  const edge = 8;
  const left = Math.min(
    Math.max(edge, bounds.right - menuWidth),
    globalThis.innerWidth - menuWidth - edge,
  );
  actionMenuPosition.value = { left, top: bounds.bottom + 4 };
  actionMenuTrigger.value = trigger;
  actionMenuFor.value = user;
  await nextTick();
  // Its own height decides the side: the items are taller under a finger.
  const menuHeight = actionMenu.value?.offsetHeight ?? 0;
  if (globalThis.innerHeight - bounds.bottom < menuHeight + edge)
    actionMenuPosition.value = {
      left,
      top: Math.max(edge, bounds.top - menuHeight - 4),
    };
  // Opened by the keyboard: the menu is teleported to the end of the page,
  // out of reach of the next Tab.
  if (event.detail === 0) actionMenu.value?.querySelector('button')?.focus();
}

function closeActionMenu() {
  actionMenuFor.value = null;
  actionMenuTrigger.value = null;
}

/** @param {PointerEvent} event */
function closeActionMenuOnOutside(event) {
  const target = event.target;
  if (!(target instanceof globalThis.Node)) return;
  if (actionMenu.value?.contains(target)) return;
  if (actionMenuTrigger.value?.contains(target)) return;
  closeActionMenu();
}

/** @param {KeyboardEvent} event */
function closeActionMenuOnEscape(event) {
  if (event.key !== 'Escape' || !actionMenuFor.value) return;
  event.preventDefault();
  const trigger = actionMenuTrigger.value;
  closeActionMenu();
  nextTick(() => trigger?.focus());
}

/** @param {string | null} value */
function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR').format(new Date(value));
}

/** @param {string} name */
function initials(name) {
  return name
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

/** @param {Record<string, any>} user */
function isAdminUser(user) {
  return (user.capabilities ?? []).includes('COMMERCIAL_ADMIN');
}

/** @param {Record<string, any>} user */
function accessType(user) {
  if (isAdminUser(user)) return 'admin';
  return user.functionName === 'Financeiro' ? 'finance' : 'seller';
}

/** @param {Record<string, any>} user */
function accessLabel(user) {
  return { seller: 'Vendedor', finance: 'Financeiro', admin: 'Administrador' }[
    accessType(user)
  ];
}

/** @param {unknown} error */
function publicMessage(error) {
  if (error instanceof ApiError) {
    if (error.code === 'EMAIL_ALREADY_REGISTERED')
      return 'Esse e-mail já pertence a outra conta.';
    if (error.code === 'USER_HAS_HISTORY')
      return 'Essa conta possui histórico e só pode ser desativada.';
    if (error.code === 'USER_IS_ADMINISTRATOR')
      return 'Contas de administrador não podem ser excluídas.';
    if (error.status === 403)
      return 'Você não tem permissão para concluir esta ação.';
    if (error.status === 404) return 'Essa conta não existe mais.';
    if (error.code === 'VERSION_CONFLICT')
      return 'A habilitação Olist mudou em outra sessão. Feche a edição, atualize a lista e tente novamente.';
  }
  return 'Não foi possível concluir. Revise os dados e tente novamente.';
}

/** @param {HTMLFormElement} form */
function formValues(form) {
  return Object.fromEntries(
    [...new globalThis.FormData(form).entries()].map(([key, value]) => [
      key,
      String(value),
    ]),
  );
}
</script>

<template>
  <div class="page users-page">
    <header class="page-heading">
      <div>
        <h1 ref="heading" tabindex="-1">Usuários</h1>
        <p>
          Gerencie as contas e os perfis de acesso ao CRM. O acesso a esta área
          é exclusivo de administradores.
        </p>
      </div>
    </header>

    <p v-if="!isAdmin" class="surface" role="status">
      Esta área é exclusiva de administradores comerciais.
    </p>

    <div v-else class="users-layout">
      <section class="surface users-list" aria-labelledby="users-overview">
        <div class="count-line">
          <div>
            <h2 id="users-overview" ref="listHeading" tabindex="-1">
              Usuários do CRM
            </h2>
          </div>
          <p v-if="loaded && !loadError">
            {{ users.length }} contas · {{ activeCount }} ativas ·
            {{ users.length - activeCount }} desativadas
          </p>
          <span
            v-else-if="!loadError"
            class="users-skeleton-count"
            aria-hidden="true"
          ></span>
        </div>

        <div v-if="loadError" class="audit-note" role="alert">
          <p>{{ loadError }}</p>
          <button
            type="button"
            :aria-disabled="loading ? 'true' : undefined"
            @click="retryLoad"
          >
            {{ loading ? 'Consultando…' : 'Tentar novamente' }}
          </button>
        </div>
        <!-- Skeleton (design.md §8): the rows the list is about to fill, so the
             form below keeps its place. -->
        <template v-else-if="!loaded">
          <p class="sr-only" role="status">Carregando contas…</p>
          <div class="users-skeleton" aria-hidden="true">
            <span v-for="row in SKELETON_ROWS" :key="row"></span>
          </div>
        </template>
        <!-- The roles keep the table a table for a screen reader where the
             rows are laid out as cards. -->
        <div v-if="loaded" class="table-wrap">
          <table class="data-table" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Usuário</th>
                <th scope="col" role="columnheader">Acesso</th>
                <th scope="col" role="columnheader">Situação</th>
                <th scope="col" role="columnheader">Criado em</th>
                <th scope="col" role="columnheader">
                  <span class="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              <tr
                v-for="user in users"
                :key="user.id"
                role="row"
                :data-disabled="Boolean(user.disabledAt)"
              >
                <td role="cell">
                  <div class="user-cell">
                    <span class="avatar" aria-hidden="true">
                      {{ initials(user.name) }}
                    </span>
                    <div>
                      <div class="user-name">{{ user.name }}</div>
                      <div class="user-email">{{ user.email }}</div>
                    </div>
                  </div>
                </td>
                <td role="cell" data-label="Acesso">
                  <span
                    class="badge"
                    :data-tone="isAdminUser(user) ? 'info' : undefined"
                  >
                    {{ accessLabel(user) }}
                  </span>
                </td>
                <td role="cell" data-label="Situação">
                  <span
                    class="badge"
                    :data-tone="user.disabledAt ? 'warning' : 'success'"
                  >
                    {{ user.disabledAt ? 'Desativado' : 'Ativo' }}
                  </span>
                </td>
                <td role="cell" data-label="Criado em">
                  {{ formatDate(user.createdAt) }}
                </td>
                <td class="row-menu-cell" role="cell">
                  <button
                    class="row-menu-trigger"
                    type="button"
                    :aria-label="`Mais ações para ${user.name}`"
                    :aria-controls="`user-actions-${user.id}`"
                    :aria-expanded="actionMenuFor?.id === user.id"
                    @click="toggleActionMenu(user, $event)"
                  >
                    <span class="action-menu-icon" aria-hidden="true">
                      <span></span><span></span><span></span>
                    </span>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <Teleport to="body">
        <div
          v-if="actionMenuFor"
          :id="`user-actions-${actionMenuFor.id}`"
          ref="actionMenu"
          class="row-menu-actions row-menu-popover"
          :style="{
            left: `${actionMenuPosition.left}px`,
            top: `${actionMenuPosition.top}px`,
          }"
        >
          <button class="small" type="button" @click="startEdit(actionMenuFor)">
            Editar
          </button>
          <button
            v-if="actionMenuFor.id !== currentUser.id"
            class="small quiet"
            type="button"
            :disabled="busy"
            @click="
              actionMenuFor.disabledAt
                ? changeDisabled(actionMenuFor, false)
                : requestDisable(actionMenuFor)
            "
          >
            {{ actionMenuFor.disabledAt ? 'Reativar' : 'Desativar' }}
          </button>
          <button
            v-if="actionMenuFor.canDelete"
            class="small"
            type="button"
            :disabled="busy"
            @click="requestDelete(actionMenuFor)"
          >
            Excluir
          </button>
        </div>
      </Teleport>

      <section
        v-if="handover"
        class="surface handover-panel"
        aria-labelledby="handover-title"
      >
        <h2 id="handover-title">{{ handover.name }}</h2>
        <p class="field-help">
          Copie o bloco abaixo e entregue à pessoa. A senha não volta a ser
          exibida depois que você sair desta tela.
        </p>
        <div class="markdown-head">
          <span class="markdown-label">Markdown</span>
          <button class="small" type="button" @click="copyMarkdown">
            {{ copied ? 'Copiado' : 'Copiar' }}
          </button>
        </div>
        <pre
          class="markdown-block"
          tabindex="0"
        ><code>{{ markdown }}</code></pre>
        <div class="button-row">
          <button class="quiet" type="button" @click="handover = null">
            Fechar
          </button>
        </div>
      </section>

      <section v-else class="surface" aria-labelledby="create-user">
        <h2 id="create-user">Criar usuário</h2>
        <form @submit.prevent="submitCreate">
          <label for="new-name">Nome</label>
          <input id="new-name" name="name" type="text" required />
          <label for="new-email">E-mail</label>
          <input id="new-email" name="email" type="email" required />
          <label for="new-access">Perfil de acesso</label>
          <select id="new-access" name="accessType" :disabled="busy">
            <option value="seller">Vendedor</option>
            <option value="finance">Financeiro</option>
            <option value="admin">Administrador</option>
          </select>
          <label class="olist-checkbox" for="new-olist">
            <input
              id="new-olist"
              name="olistEnabled"
              type="checkbox"
              :disabled="busy"
            />
            Habilitado Olist
          </label>
          <p class="field-help">
            Permite consultar e operar pedidos no Olist, sem conceder edição de
            pedidos de outras pessoas.
          </p>
          <label for="new-password">Senha</label>
          <input
            id="new-password"
            name="password"
            type="text"
            autocomplete="off"
            required
          />
          <p class="field-help">
            Você define a senha. Ela aparece uma única vez, no bloco pronto para
            copiar.
          </p>
          <div class="button-row">
            <button class="primary" type="submit" :disabled="busy">
              {{ busy ? 'Criando…' : 'Criar usuário' }}
            </button>
          </div>
        </form>
      </section>
    </div>

    <dialog
      ref="editDialog"
      class="command-dialog"
      aria-labelledby="edit-title"
      @cancel.prevent="escapeEdit"
      @keydown.esc.prevent.stop="escapeEdit"
      @pointerdown="pressedEdit"
      @click="releasedEdit"
      @close="editing = null"
    >
      <form v-if="editing" @submit.prevent="submitEdit">
        <h2 id="edit-title">{{ editing.name }}</h2>
        <p
          v-if="editError"
          ref="editNotice"
          class="edit-error"
          role="alert"
          tabindex="-1"
        >
          {{ editError }}
        </p>
        <label for="edit-name">Nome</label>
        <input
          id="edit-name"
          v-model="draft.name"
          name="name"
          type="text"
          required
        />
        <label for="edit-email">E-mail</label>
        <input
          id="edit-email"
          v-model="draft.email"
          name="email"
          type="email"
          required
        />
        <label for="edit-access">Perfil de acesso</label>
        <select
          id="edit-access"
          v-model="draft.accessType"
          name="accessType"
          :disabled="busy || editing.id === currentUser.id"
          :aria-describedby="
            editing.id === currentUser.id ? 'own-access-help' : undefined
          "
        >
          <option value="seller">Vendedor</option>
          <option value="finance">Financeiro</option>
          <option value="admin">Administrador</option>
        </select>
        <p
          v-if="editing.id === currentUser.id"
          id="own-access-help"
          class="field-help"
        >
          Seu próprio perfil de acesso não pode ser alterado.
        </p>
        <label class="olist-checkbox" for="edit-olist">
          <input
            id="edit-olist"
            v-model="draft.olistEnabled"
            name="olistEnabled"
            type="checkbox"
            :disabled="
              busy ||
              (editing.id === currentUser.id && editing.olistEnabled !== true)
            "
            aria-describedby="edit-olist-help"
          />
          Habilitado Olist
        </label>
        <p id="edit-olist-help" class="field-help">
          {{
            editing.id === currentUser.id && editing.olistEnabled !== true
              ? 'Outro administrador deve habilitar seu acesso ao Olist.'
              : 'A alteração vale para as sessões e operações em andamento.'
          }}
        </p>
        <label for="edit-password">Nova senha</label>
        <input
          id="edit-password"
          v-model="draft.password"
          name="password"
          type="text"
          autocomplete="off"
          placeholder="Deixe em branco para manter a atual"
        />
        <p class="field-help">
          Trocar a senha não derruba as sessões abertas: ela vale a partir do
          próximo login.
        </p>
        <div
          v-if="discarding"
          class="op-inline-confirm"
          role="group"
          aria-labelledby="edit-discard"
        >
          <p id="edit-discard">
            Descartar as alterações desta conta? Nada do que você mudou aqui foi
            salvo.
          </p>
          <button ref="keepEditing" type="button" @click="keepEdit">
            Manter edição
          </button>
          <button type="button" class="danger" @click="leaveEdit(discarding)">
            Descartar alterações
          </button>
        </div>
        <div v-else class="dialog-footer">
          <button
            v-if="editing.id !== currentUser.id && !editing.disabledAt"
            class="danger"
            type="button"
            :disabled="busy"
            @click="leaveEdit('disable')"
          >
            Desativar conta
          </button>
          <span v-else></span>
          <div class="button-row">
            <button
              class="quiet"
              type="button"
              :disabled="busy"
              @click="leaveEdit('close')"
            >
              Cancelar
            </button>
            <button class="primary" type="submit" :disabled="busy">
              {{ busy ? 'Salvando…' : 'Salvar alterações' }}
            </button>
          </div>
        </div>
      </form>
    </dialog>

    <div
      v-if="confirmingDisable"
      class="overlay"
      @click.self="cancelDisable"
      @keydown.esc="cancelDisable"
    >
      <section
        class="dialog delete-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="disable-title"
        aria-describedby="disable-description"
      >
        <h2 id="disable-title">Desativar {{ confirmingDisable.name }}?</h2>
        <p id="disable-description">
          A pessoa perde o acesso ao CRM na hora e deixa de poder assumir
          atendimentos. Conversas e pedidos já registrados continuam no
          histórico, e a conta pode ser reativada depois.
        </p>
        <div class="dialog-footer">
          <span></span>
          <div class="button-row">
            <button
              ref="disableCancel"
              class="quiet"
              type="button"
              :disabled="busy"
              @click="cancelDisable"
            >
              Cancelar
            </button>
            <button
              class="danger"
              type="button"
              :disabled="busy"
              @click="confirmDisable"
            >
              {{ busy ? 'Desativando…' : 'Desativar conta' }}
            </button>
          </div>
        </div>
      </section>
    </div>

    <div
      v-if="confirmingDelete"
      class="overlay"
      @click.self="cancelDelete"
      @keydown.esc="cancelDelete"
    >
      <section
        class="dialog delete-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        aria-describedby="delete-description"
      >
        <h2 id="delete-title">Excluir {{ confirmingDelete.name }}?</h2>
        <p id="delete-description">
          Esta ação remove a conta permanentemente e não pode ser desfeita.
        </p>
        <div class="dialog-footer">
          <span></span>
          <div class="button-row">
            <button
              ref="deleteCancel"
              class="quiet"
              type="button"
              :disabled="busy"
              @click="cancelDelete"
            >
              Cancelar
            </button>
            <button
              class="danger"
              type="button"
              :disabled="busy"
              @click="deleteUser"
            >
              {{ busy ? 'Excluindo…' : 'Excluir conta' }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.users-list {
  container-type: inline-size;
}
.users-list .audit-note {
  margin-block: 0 var(--space-4);
}
.op-inline-confirm {
  border-radius: var(--radius-md);
}
.op-inline-confirm p {
  flex-basis: 100%;
}
.edit-error {
  margin: 0;
  padding: var(--space-3);
  color: var(--status-error-text);
  background: var(--status-error-surface);
  border-radius: var(--radius-md);
}
/* Still boxes with the height of what they stand for. */
.users-skeleton {
  display: grid;
  gap: var(--space-4);
}
.users-skeleton span {
  block-size: 3.25rem;
}
.users-skeleton span,
.users-skeleton-count {
  background: var(--color-surface-raised);
  border-radius: var(--radius-sm);
}
.users-skeleton-count {
  inline-size: 14rem;
  block-size: 1.25rem;
}
/* SH-10: the menu is always in view. The account column gives way first,
   breaking a long e-mail, and the others keep their words whole. */
.data-table td:first-child {
  min-inline-size: 10rem;
  white-space: normal;
  overflow-wrap: anywhere;
}
.data-table :is(th, td):not(:first-child) {
  white-space: nowrap;
}
/* A button that takes the touch target on phones and tablets. */
@media (max-width: 768px), (pointer: coarse) {
  .users-page button,
  .command-dialog button,
  .row-menu-popover .small {
    min-block-size: var(--target-min);
  }
  .row-menu-trigger {
    inline-size: var(--target-min);
    block-size: var(--target-min);
  }
}
/* SH-10 / PRODUCT.md (mobile-first): where the table does not fit, each
   account is a card with everything in view, the menu beside the name. */
@container (max-width: 38rem) {
  .users-skeleton span {
    block-size: 6.5rem;
  }
  .data-table,
  .data-table tbody {
    display: block;
  }
  .data-table thead {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .data-table tbody tr {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    gap: var(--space-3) var(--space-4);
    padding-block: var(--space-4);
    border-block-end: 1px solid var(--color-border-subtle);
  }
  .data-table tbody tr:first-child {
    padding-block-start: 0;
  }
  .data-table tbody tr:last-child {
    padding-block-end: 0;
    border-block-end: 0;
  }
  .data-table td,
  .data-table .row-menu-cell {
    inline-size: auto;
    min-inline-size: 0;
    padding: 0;
    border: 0;
  }
  .data-table td:first-child {
    flex: 1 1 calc(100% - var(--target-min) - var(--space-4));
  }
  /* Beside the name: the menu leads the facts, which wrap below. */
  .data-table .row-menu-cell {
    flex: none;
    order: 1;
  }
  .data-table td[data-label] {
    order: 2;
  }
  .data-table td[data-label]::before {
    display: block;
    margin-block-end: var(--space-1);
    color: var(--color-text-muted);
    font-size: var(--text-xs);
    content: attr(data-label);
  }
}
</style>
