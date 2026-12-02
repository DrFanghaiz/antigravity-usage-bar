import { existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEST = join(homedir(), '.gemini', 'config', 'plugins', 'antigravity-usage-bar');

if (existsSync(DEST)) {
  rmSync(DEST, { recursive: true, force: true });
  console.log(`Removed plugin directory ${DEST}`);
} else {
  console.log(`Plugin directory ${DEST} does not exist`);
}
