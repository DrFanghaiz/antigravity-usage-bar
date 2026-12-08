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

const psQuote = (p) => p.replace(/'/g, "''");

if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.IO.Compression',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        `$src = (Resolve-Path -LiteralPath '${psQuote(PLUGIN_DIR)}').Path`,
        `$dst = '${psQuote(ZIP_PATH)}'`,
        '$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)',
        'try {',
        '  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {',
        '    $rel = $_.FullName.Substring($src.Length).TrimStart("\\", "/").Replace("\\", "/")',
        '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
        '  }',
        '} finally {',
        '  $zip.Dispose()',
        '}',
        '$verify = [System.IO.Compression.ZipFile]::OpenRead($dst)',
        'try {',
        "  $names = @($verify.Entries | ForEach-Object { $_.FullName })",
        "  if ($names -notcontains 'plugin.json') { throw 'Packaged ZIP is missing root plugin.json' }",
        "  if ($names -notcontains 'sidecars/usage-bar/sidecar.json') { throw 'Packaged ZIP is missing sidecars/usage-bar/sidecar.json' }",
        '} finally {',
        '  $verify.Dispose()',
        '}',
      ].join('; '),
    ],
    { stdio: 'inherit' },
  );
} else {
  execFileSync('zip', ['-r', ZIP_PATH, '.'], {
    cwd: PLUGIN_DIR,
    stdio: 'inherit',
  });
}

const sha256 = createHash('sha256').update(readFileSync(ZIP_PATH)).digest('hex');
writeFileSync(CHECKSUMS_PATH, `${sha256}  ${ZIP_NAME}\n`, 'utf8');
console.log(`Packaged: ${ZIP_PATH}`);
console.log(`SHA-256:  ${sha256}`);
