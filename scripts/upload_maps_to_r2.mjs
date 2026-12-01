import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const MAPS_ROOT = path.join(ROOT_DIR, 'public', 'maps');
const BUCKET_NAME = 'ff7-notes-maps';
const CONCURRENCY = 8;

function collectPngFiles(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectPngFiles(abs, rel));
    } else if (entry.name.toLowerCase().endsWith('.png')) {
      results.push({ abs, key: rel });
    }
  }
  return results;
}

async function uploadOne(item) {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const args = [
    '--no-install',
    'wrangler',
    'r2',
    'object',
    'put',
    `${BUCKET_NAME}/${item.key}`,
    '--file',
    item.abs,
    '--content-type',
    'image/png',
    '--remote',
  ];
  await execFileAsync(npxCmd, args, { cwd: ROOT_DIR, shell: process.platform === 'win32' });
}

async function main() {
  const files = collectPngFiles(MAPS_ROOT);
  if (files.length === 0) {
    console.error(`[R2] No PNG files found in ${MAPS_ROOT}`);
    process.exit(1);
  }

  console.log(`[R2] Uploading ${files.length} PNG textures to ${BUCKET_NAME} (concurrency ${CONCURRENCY})...`);
  let cursor = 0;
  let completed = 0;
  const failures = [];

  async function worker() {
    while (cursor < files.length) {
      const idx = cursor++;
      const item = files[idx];
      try {
        await uploadOne(item);
        completed++;
        if (completed % 25 === 0 || completed === files.length) {
          console.log(`[R2] Progress: ${completed}/${files.length}`);
        }
      } catch (err) {
        failures.push({ key: item.key, error: err.stderr || err.message });
        console.error(`[R2] Failed ${item.key}:`, err.stderr || err.message);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, () => worker()));

  if (failures.length > 0) {
    console.error(`[R2] Completed with ${failures.length} failures.`);
    process.exit(1);
  }
  console.log(`[R2] All ${completed} PNG files uploaded cleanly.`);
}

main();
