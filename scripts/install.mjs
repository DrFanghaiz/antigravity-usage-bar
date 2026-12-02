import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'dist', 'antigravity-usage-bar');
const DEST = join(homedir(), '.gemini', 'config', 'plugins', 'antigravity-usage-bar');

if (!existsSync(SRC)) {
  throw new Error(`Build output not found at ${SRC}. Run npm run build first.`);
}

mkdirSync(DEST, { recursive: true });
cpSync(SRC, DEST, { recursive: true, force: true });

console.log(`Installed Antigravity Usage Bar plugin to ${DEST}`);
