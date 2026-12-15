import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tool } from './common.mjs';
await rm(resolve(tool, 'dist'), { recursive: true, force: true });
