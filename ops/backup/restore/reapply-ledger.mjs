// INT-3 / T07.3 — reaplica o ledger de exclusões no ambiente de drill.
// Uso: node reapply-ledger.mjs --ledger <deletions.ndjson do snapshot mais
//        novo> [--out reapply-result.json]
// Idempotente: objeto ausente e linha inexistente contam como sucesso.
// - object:     apaga a chave do bucket de drill (rclone, config só por env);
// - order_file: apaga crm.order_files por id e os objetos
//               orders/<orderId>/<fileId> e <...>.thumbnail.webp;
// - user:       apaga crm.users por id se existir; violação de FK é contada
//               como fk_skipped (sem cascata) e o smoke acusa a linha.
// Saída: só contagens.

import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import {
  drillSettings,
  parseFlags,
  psql,
  rcloneObjectStore,
  requireFlag,
} from './drill-exec.mjs';
import {
  buildReapplyPlan,
  buildReapplySql,
  dedupeLedger,
  parseLedger,
  parseReapplySqlOutput,
  reapplyObjects,
} from './lib.mjs';

/**
 * @param {string} ledgerText
 * @param {{ runSql: (sql: string) => Promise<string>, store: import('./lib.mjs').ObjectStoreAdapter }} adapters
 */
export async function reapplyLedger(ledgerText, adapters) {
  const parsed = parseLedger(ledgerText);
  const { duplicates } = dedupeLedger(parsed.entries);
  const plan = buildReapplyPlan(parsed.entries);
  const database = parseReapplySqlOutput(
    await adapters.runSql(buildReapplySql(plan.database)),
  );
  const objects = await reapplyObjects(plan.objects, adapters.store);
  // FK pulada não derruba a reaplicação (relata e segue), mas o smoke falha
  // enquanto a linha apagada continuar no banco restaurado.
  const passed = parsed.invalid === 0 && objects.stillPresent === 0;
  return {
    database,
    fkSkipped: database.order_file.fk_skipped + database.user.fk_skipped,
    ledger: {
      duplicates,
      entries: parsed.entries.length,
      invalid: parsed.invalid,
    },
    objects,
    passed,
    schemaVersion: 1,
  };
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const ledgerText = await readFile(requireFlag(flags, 'ledger'), 'utf8');
  const { crmDatabase } = drillSettings();
  const result = await reapplyLedger(ledgerText, {
    runSql: (sql) => psql('crm-postgres', crmDatabase, sql, 'reapply-sql'),
    store: rcloneObjectStore(),
  });
  const text = `${JSON.stringify(result, null, 2)}\n`;
  const out = flags.get('out');
  if (out) await writeFile(out, text, { mode: 0o600 });
  process.stdout.write(text);
  process.exitCode = result.passed ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    process.stderr.write(
      `REAPPLY_FAILED ${error instanceof Error ? error.message : 'unknown'}\n`,
    );
    process.exitCode = 2;
  });
}
