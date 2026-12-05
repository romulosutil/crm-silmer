// Prints the whole seconds until the next hourly run (minute BACKUP_MINUTE,
// UTC). Used by entrypoint.sh; exits 1 on an invalid BACKUP_MINUTE.

import { nextRunAt, parseBackupMinute } from './lib.mjs';

try {
  const minute = parseBackupMinute(process.env.BACKUP_MINUTE);
  const now = new Date();
  const seconds = Math.ceil(
    (nextRunAt(now, minute).getTime() - now.getTime()) / 1000,
  );
  process.stdout.write(`${Math.max(1, seconds)}\n`);
} catch {
  process.stderr.write('CONFIG_INVALID:backup-minute\n');
  process.exitCode = 1;
}
