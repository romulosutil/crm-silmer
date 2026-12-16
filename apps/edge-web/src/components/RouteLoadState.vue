<script setup>
import { ref } from 'vue';

defineProps({ failed: { type: Boolean, default: false } });
defineEmits(['retry']);
const panel = ref(null);
defineExpose({ focusError: () => panel.value?.focus() });

function reloadPage() {
  globalThis.location.reload();
}
</script>

<template>
  <section
    v-if="failed"
    ref="panel"
    class="surface route-load-state"
    role="alert"
    tabindex="-1"
    aria-labelledby="route-load-title"
  >
    <h1 id="route-load-title">Não foi possível abrir esta tela</h1>
    <p>Confira sua conexão e tente abrir a tela novamente.</p>
    <div class="route-load-actions">
      <button class="primary" type="button" @click="$emit('retry')">
        Tentar abrir novamente
      </button>
      <button type="button" @click="reloadPage">Recarregar página</button>
    </div>
    <p class="route-load-note">
      Ao recarregar, alterações não salvas podem ser perdidas. Se estava
      conectando uma conta, poderá ser necessário iniciar a conexão novamente.
    </p>
  </section>
  <p v-else class="route-load-state" role="status">Carregando tela…</p>
</template>

<style scoped>
.route-load-state {
  margin: var(--space-4);
}
.route-load-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-block: var(--space-4);
}
.route-load-note {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
</style>
