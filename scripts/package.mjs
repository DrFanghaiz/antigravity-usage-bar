import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const PLUGIN_DIR = join(ROOT, 'dist', 'antigravity-usage-bar');
const ZIP_NAME = `antigravity-usage-bar-v${pkg.version}.zip`;
const ZIP_PATH = join(ROOT, 'dist', ZIP_NAME);
const CHECKSUMS_PATH = join(ROOT, 'dist', 'checksums.txt');

if (!existsSync(PLUGIN_DIR)) {
  throw new Error(`Missing build directory ${PLUGIN_DIR}. Run npm run build first.`);
}

rmSync(ZIP_PATH, { force: true });

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${PLUGIN_DIR}' -DestinationPath '${ZIP_PATH}' -Force`,
    ],
    { stdio: 'inherit' },
  );
} else {
  execFileSync('zip', ['-r', ZIP_PATH, 'antigravity-usage-bar'], {
    cwd: join(ROOT, 'dist'),
    stdio: 'inherit',
  });
}

const sha256 = createHash('sha256').update(readFileSync(ZIP_PATH)).digest('hex');
writeFileSync(CHECKSUMS_PATH, `${sha256}  ${ZIP_NAME}\n`, 'utf8');
console.log(`Packaged: ${ZIP_PATH}`);
console.log(`SHA-256:  ${sha256}`);
