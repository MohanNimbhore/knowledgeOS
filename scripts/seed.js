#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const backendScript = join(currentDir, '..', 'backend', 'scripts', 'seed.js');
const result = spawnSync(process.execPath, [backendScript], { stdio: 'inherit' });

if (result.error) {
  console.error(`Failed to start seed script: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);