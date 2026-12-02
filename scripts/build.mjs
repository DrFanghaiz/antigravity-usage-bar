import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_PLUGIN = join(ROOT, 'dist', 'antigravity-usage-bar');
const OUT_BIN = join(OUT_PLUGIN, 'bin');
const OUT_SIDECAR = join(OUT_PLUGIN, 'sidecars', 'usage-bar');
const OUT_ASSETS = join(OUT_PLUGIN, 'assets');

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

rmSync(OUT_PLUGIN, { recursive: true, force: true });
mkdirSync(OUT_BIN, { recursive: true });
mkdirSync(OUT_SIDECAR, { recursive: true });
mkdirSync(OUT_ASSETS, { recursive: true });

const uiCss = await esbuild.transform(readFileSync(join(ROOT, 'src', 'ui', 'styles.css'), 'utf8'), {
  loader: 'css',
  minify: true,
});
const templateHtml = readFileSync(join(ROOT, 'src', 'ui', 'index.html'), 'utf8');

async function buildSingleHtml(entryFile, outFile, injectPreload = false) {
  const uiBundle = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    write: false,
  });
  const bundledJs = uiBundle.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
  let html = templateHtml
    .replace('/*__INLINE_CSS__*/', () => uiCss.code)
    .replace('/*__INLINE_JS__*/', () => bundledJs);
  if (injectPreload) {
    html = html.replace('</head>', '  <script src="/preload.js"></script>\n</head>');
  }
  writeFileSync(outFile, html, 'utf8');
}

// 1. Build MCP App HTML & Sidecar Web UI HTML
await buildSingleHtml(join(ROOT, 'src', 'ui', 'app.ts'), join(OUT_BIN, 'app.html'), false);
await buildSingleHtml(join(ROOT, 'src', 'ui', 'sidecarApp.ts'), join(OUT_BIN, 'sidecar.html'), true);

// 2. Bundle Node MCP server into single self-contained ESM file
await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'server', 'index.ts')],
  bundle: true,
  minify: false,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  outfile: join(OUT_BIN, 'server.mjs'),
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  external: ['node:*'],
});

// 3. Bundle Sidecar daemon
await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'sidecar', 'index.ts')],
  bundle: true,
  minify: false,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  outfile: join(OUT_SIDECAR, 'main.mjs'),
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  external: ['node:*'],
});

// 4. Bundle in-app CDP UI injector script (IIFE)
const injectBuild = await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'native', 'entry.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  write: false,
  define: {
    __ANTIBAR_VERSION__: JSON.stringify(pkg.version),
    __ANTIBAR_HASH__: JSON.stringify('pending'),
  },
});
const rawInjectCode = injectBuild.outputFiles[0].text;
const injectHash = createHash('sha256').update(rawInjectCode).digest('hex').slice(0, 12);
const finalInjectBuild = await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'native', 'entry.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  outfile: join(OUT_BIN, 'native-inject.js'),
  define: {
    __ANTIBAR_VERSION__: JSON.stringify(pkg.version),
    __ANTIBAR_HASH__: JSON.stringify(injectHash),
  },
});
void finalInjectBuild;

// 4. Emit plugin.json, mcp_config.json, sidecar.json, logo.svg
const pluginManifest = {
  name: 'antigravity-usage-bar',
  displayName: 'Antigravity Usage Bar',
  version: pkg.version,
  description:
    'View real-time Antigravity model remaining quota, reset countdowns, sampled quota changes, and local token usage analytics.',
  logo: 'assets/logo.svg',
  suggestedPrompts: [
    'Open Usage Bar to inspect remaining model quota',
    'Show today and this week token usage and API equivalent',
    'Check sampled quota delta across reset cycles',
  ],
};
writeFileSync(join(OUT_PLUGIN, 'plugin.json'), JSON.stringify(pluginManifest, null, 2) + '\n', 'utf8');

const mcpConfig = {
  mcpServers: {
    usage: {
      command: 'node',
      args: ['${PLUGIN_ROOT}/bin/server.mjs'],
      env: {
        PLUGIN_DATA: '${PLUGIN_DATA}',
        NODE_USE_ENV_PROXY: '0',
      },
    },
  },
};
writeFileSync(join(OUT_PLUGIN, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

const sidecarConfig = {
  command: 'node',
  args: ['main.mjs'],
  env: {
    NODE_USE_ENV_PROXY: '0',
  },
  restart_policy: 'always',
  display_name: 'Usage Bar',
  description: 'Antigravity model remaining quota, reset countdown, and local token usage bar.',
  has_web_ui: true,
  agent_permissions: {
    allows_user_interactions: false,
  },
  ui_config: {
    display_name: 'Usage Bar',
    views: [
      {
        path: '/',
        entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
        title: 'Usage Bar',
      },
    ],
  },
};
writeFileSync(join(OUT_SIDECAR, 'sidecar.json'), JSON.stringify(sidecarConfig, null, 2) + '\n', 'utf8');

copyFileSync(join(ROOT, 'assets', 'logo.svg'), join(OUT_ASSETS, 'logo.svg'));

console.log(`Built plugin bundle at ${OUT_PLUGIN}`);
