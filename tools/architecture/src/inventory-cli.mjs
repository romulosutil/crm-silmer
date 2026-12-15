import { writeFile } from 'node:fs/promises';
import { collectDocker, dockerReader } from './inventory.mjs';
try {
  const [flag, socket, outFlag, output] = process.argv.slice(2);
  if (
    flag !== '--socket' ||
    outFlag !== '--output' ||
    !output ||
    process.argv.length !== 6
  )
    throw new Error(
      'Use: inventory --socket unix:///var/run/docker.sock --output /caminho/privado/inventory.json',
    );
  const snapshot = collectDocker(dockerReader(socket));
  await writeFile(output, JSON.stringify(snapshot, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  console.log(
    'Inventário sanitizado criado. Nenhuma configuração foi alterada.',
  );
} catch (error) {
  console.error(
    error.message.startsWith('Use:')
      ? error.message
      : 'INVENTORY_COLLECTION_FAILED',
  );
  process.exitCode = 1;
}
