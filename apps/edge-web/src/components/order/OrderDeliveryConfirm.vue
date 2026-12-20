<script setup>
import { nextTick, ref } from 'vue';
import { commandKey } from '../../lib/api-client.js';

// PED-03: "Marcar como entregue" on the list asks first, with the words of
// the order page ("Confirmar entrega", OrderMilestonesSection): the stage only
// moves forward. The list sends the request; this dialog asks and reports.
const props = defineProps({
  /** @type {import('vue').PropType<(order: any, key: string) => Promise<{ok: boolean, blocked?: boolean, message?: string}>>} */
  deliver: { type: Function, required: true },
});
const emit = defineEmits(['closed']);

/** @type {import('vue').Ref<HTMLDialogElement|null>} */
const dialog = ref(null);
/** @type {import('vue').Ref<HTMLButtonElement|null>} */
const cancelButton = ref(null);
/** @type {import('vue').Ref<HTMLElement|null>} */
const alert = ref(null);
/** @type {import('vue').Ref<any>} */
const order = ref(null);
const busy = ref(false);
const error = ref('');
// The order changed: nothing is sent over a version the person did not see.
const blocked = ref(false);
/** @type {EventTarget|null} */
let trigger = null;
// One key per question: trying again never records the delivery twice.
let key = '';
let delivered = false;

/** @param {any} target @param {EventTarget|null} opener */
async function open(target, opener) {
  if (dialog.value?.open) return;
  order.value = target;
  trigger = opener;
  key = commandKey();
  delivered = false;
  busy.value = false;
  error.value = '';
  blocked.value = false;
  await nextTick();
  dialog.value?.showModal();
  cancelButton.value?.focus();
}

async function submit() {
  if (busy.value || blocked.value || !order.value) return;
  busy.value = true;
  error.value = '';
  const result = await props.deliver(order.value, key);
  busy.value = false;
  if (result.ok) {
    delivered = true;
    dialog.value?.close();
    return;
  }
  error.value = result.message ?? '';
  blocked.value = result.blocked === true;
  await nextTick();
  alert.value?.focus();
}

/** Esc waits for the answer on its way. @param {Event} event */
function holdWhileBusy(event) {
  if (busy.value) event.preventDefault();
}

function cancel() {
  if (!busy.value) dialog.value?.close();
}

function closed() {
  emit('closed', {
    delivered,
    failed: error.value !== '',
    order: order.value,
    trigger,
  });
  trigger = null;
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="command-dialog order-delivery-confirm"
    aria-labelledby="order-delivery-confirm-title"
    aria-describedby="order-delivery-confirm-question order-delivery-confirm-effect"
    @cancel="holdWhileBusy"
    @close="closed"
  >
    <form v-if="order" @submit.prevent="submit">
      <h2 id="order-delivery-confirm-title">Confirmar entrega</h2>
      <p id="order-delivery-confirm-question">
        Confirma que o cliente recebeu o pedido {{ order.number }}?
      </p>
      <p id="order-delivery-confirm-effect">
        A entrega será registrada com o dia atual de São Paulo e o pedido sai da
        produção. O pagamento e o saldo permanecem iguais. Para corrigir a data
        depois, abra o pedido.
      </p>
      <p v-if="error" ref="alert" role="alert" tabindex="-1" class="op-alert">
        {{ error }}
      </p>
      <div class="op-form-actions">
        <button
          ref="cancelButton"
          type="button"
          :aria-disabled="busy || undefined"
          @click="cancel"
        >
          {{ blocked ? 'Fechar' : 'Cancelar' }}
        </button>
        <button
          v-if="!blocked"
          type="submit"
          class="op-save"
          :aria-busy="busy || undefined"
          :aria-disabled="busy || undefined"
        >
          {{ busy ? 'Salvando…' : 'Sim, confirmar entrega' }}
        </button>
      </div>
    </form>
  </dialog>
</template>
