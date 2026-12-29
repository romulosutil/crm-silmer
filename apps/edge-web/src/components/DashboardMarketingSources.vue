<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { useLatestRead } from '../lib/dashboard-read.js';
import { PERIODS, shortDay } from '../lib/dashboard-format.js';
import {
  pieceLabel,
  sourceCount,
  sourceLabel,
  sourceNotes,
  sourceRows,
} from '../lib/marketing-sources.js';

// ORI-MKT-06: new conversations by origin and how many cite abadá.
const props = defineProps({
  period: { type: String, default: '30dias' },
  revision: { type: Number, default: 0 },
});
const heading = ref(null);
const read = useLatestRead({
  unavailable: 'Não foi possível consultar a origem das conversas.',
  stale:
    'Não foi possível atualizar a origem das conversas. Confira a última leitura.',
});
const report = computed(() =>
  read.data.value?.period === props.period ? read.data.value : null,
);
const rows = computed(() => sourceRows(report.value));
const notes = computed(() => sourceNotes(report.value));
const days = computed(() => [...(report.value?.daily ?? [])].reverse());
const periodLabel = computed(
  () => PERIODS.find((option) => option.key === props.period)?.label ?? '',
);
function load() {
  return read.load(
    '/api/v1/dashboard/metrics/sources?period=' +
      encodeURIComponent(props.period),
  );
}
async function retry() {
  if (read.loading.value) return;
  if (await load()) {
    await nextTick();
    heading.value?.focus();
  }
}
watch(() => [props.period, props.revision], load, { immediate: true });
</script>
<template>
  <section
    class="dashboard-panel"
    aria-labelledby="dashboard-sources-title"
    :aria-busy="read.loading.value ? 'true' : undefined"
  >
    <div class="dashboard-panel-head">
      <div>
        <h2 id="dashboard-sources-title" ref="heading" tabindex="-1">
          Conversas novas por origem
        </h2>
        <p>
          {{ periodLabel
          }}<template v-if="report">
            · {{ shortDay(report.from) }} a {{ shortDay(report.to) }} ·
            {{
              sourceCount(report.totals.conversations, report.totals.abada)
            }}</template
          >
        </p>
      </div>
    </div>
    <div v-if="read.error.value" class="audit-note" role="alert">
      <p>{{ read.error.value }}</p>
      <button
        type="button"
        :aria-disabled="read.loading.value ? 'true' : undefined"
        @click="retry"
      >
        {{ read.loading.value ? 'Consultando…' : 'Consultar origem novamente' }}
      </button>
    </div>
    <p v-if="read.loading.value && !report" role="status">
      Consultando a origem das conversas…
    </p>
    <template v-if="report">
      <ul v-if="rows.length" class="dashboard-reasons" role="list">
        <li v-for="row in rows" :key="row.source">
          <span class="dashboard-reason-head"
            ><span>{{ row.label }}</span
            ><strong>{{
              sourceCount(row.conversations, row.abada)
            }}</strong></span
          >
          <span class="dashboard-meter" aria-hidden="true"
            ><span :style="{ inlineSize: `${row.share}%` }"></span
          ></span>
          <span
            v-for="piece in row.pieces"
            :key="piece.piece"
            class="dashboard-reason-head source-piece"
            ><span>{{ pieceLabel(piece.piece) }}</span
            ><span>{{
              sourceCount(piece.conversations, piece.abada)
            }}</span></span
          >
        </li>
      </ul>
      <p v-else-if="report.measuredSince" class="dashboard-performance-note">
        Nenhuma conversa nova medida no período.
      </p>
      <details v-if="days.length">
        <summary>Ver por dia</summary>
        <ul class="dashboard-reasons source-days" role="list">
          <li v-for="day in days" :key="day.day + day.source">
            <span class="dashboard-reason-head"
              ><span
                >{{ shortDay(day.day) }} · {{ sourceLabel(day.source) }}</span
              ><span>{{
                sourceCount(day.conversations, day.abada)
              }}</span></span
            >
          </li>
        </ul>
      </details>
      <p class="dashboard-panel-note">{{ notes.join(' ') }}</p>
    </template>
  </section>
</template>
<style scoped>
.source-piece {
  padding-inline-start: var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.source-days {
  margin-block-start: var(--space-3);
}
</style>
