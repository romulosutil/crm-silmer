import { resolve } from 'node:path';
import { readJson, root } from './common.mjs';
import { compareInventory } from './inventory.mjs';
try {
  const args = process.argv.slice(2);
  if (args.length > 2 || (args[1] && args[1] !== '--strict'))
    throw new Error('INVALID_ARGUMENTS');
  const snapshot = await readJson(
    resolve(
      args[0] ?? resolve(root, 'docs/architecture/production-observed.json'),
    ),
  );
  const report = compareInventory(
    await readJson(resolve(root, 'docs/architecture/production-policy.json')),
    snapshot,
  );
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'drift' || report.status === 'stale')
    process.exitCode = 2;
  else if (args[1] === '--strict' && report.status !== 'matched')
    process.exitCode = 3;
} catch {
  console.error('INVENTORY_INVALID_OR_UNSAFE');
  process.exitCode = 1;
}
