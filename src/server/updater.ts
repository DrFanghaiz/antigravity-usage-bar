import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { UpdateStateSnapshot } from '../shared/types.js';

export const GITHUB_REPO = 'DrFanghaiz/antigravity-usage-bar';
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases`;
const CHECK_TTL_MS = 12 * 60 * 60 * 1000;
const ERROR_BACKOFF_MS = 30 * 60 * 1000;
const MAX_ZIP_BYTES = 50 * 1024 * 1024;

export function normalizeVersion(raw: string): string {
  return String(raw || '').trim().replace(/^v/i, '');
}

export function compareVersions(aRaw: string, bRaw: string): number {
  const aParts = normalizeVersion(aRaw).split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : 0));
  const bParts = normalizeVersion(bRaw).split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : 0));
  const len = Math.max(3, aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const a = aParts[i] ?? 0;
    const b = bParts[i] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

function isAllowedGitHubUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    return u.hostname === 'github.com' || u.hostname === 'objects.githubusercontent.com' || u.hostname.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export function parseChecksumText(text: string, assetName: string): string | null {
  const target = String(assetName || '').trim().toLowerCase();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([a-f0-9]{64})(?:\s+\*?(.+))?$/i);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const file = (m[2] || '').trim().replace(/^\.\/+/, '').toLowerCase();
    if (!file || !target || file === target || file.endsWith(`/${target}`)) {
      return hash;
    }
  }
  return null;
}

export function verifyBufferSha256(buf: Buffer, expectedHex: string): boolean {
  const clean = String(expectedHex || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(clean)) return false;
  const actual = createHash('sha256').update(buf).digest('hex').toLowerCase();
  return actual === clean;
}

export function parseGitHubReleasePayload(raw: unknown, currentVersion: string): {
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  assetName: string | null;
  assetUrl: string | null;
  checksumUrl: string | null;
  expectedSha256: string | null;
} {
  const obj = (raw ?? {}) as {
    tag_name?: unknown;
    html_url?: unknown;
    body?: unknown;
    assets?: Array<{ name?: unknown; browser_download_url?: unknown }>;
  };
  const tag = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : '';
  const latestVersion = normalizeVersion(tag);
  if (!latestVersion || !/^\d+(?:\.\d+){2,}(?:[-+][\w.-]+)?$/.test(latestVersion)) {
    throw new Error('GitHub Release 缺少有效版本号');
  }

  const releaseUrl =
    typeof obj.html_url === 'string' && isAllowedGitHubUrl(obj.html_url)
      ? obj.html_url
      : `${RELEASES_PAGE_URL}/tag/v${latestVersion}`;

  let assetName: string | null = null;
  let assetUrl: string | null = null;
  let checksumUrl: string | null = null;
  const assets = Array.isArray(obj.assets) ? obj.assets : [];
  for (const a of assets) {
    const name = typeof a?.name === 'string' ? a.name.trim() : '';
    const dl = typeof a?.browser_download_url === 'string' ? a.browser_download_url.trim() : '';
    if (!isAllowedGitHubUrl(dl)) continue;
    if (!assetUrl && name.endsWith('.zip')) {
      assetName = name;
      assetUrl = dl;
    } else if (!checksumUrl && (/^checksums?\.txt$/i.test(name) || name.endsWith('.sha256'))) {
      checksumUrl = dl;
    }
  }

  let expectedSha256: string | null = null;
  if (typeof obj.body === 'string') {
    const m = obj.body.match(/SHA-?256[:：\s`]*([a-f0-9]{64})/i);
    if (m) expectedSha256 = m[1].toLowerCase();
  }

  return {
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    releaseUrl,
    assetName,
    assetUrl,
    checksumUrl,
    expectedSha256,
  };
}

export function defaultPluginInstallDir(): string {
  return join(homedir(), '.gemini', 'config', 'plugins', 'antigravity-usage-bar');
}

export function resolveExtractedPluginRoot(extractDir: string): string | null {
  if (existsSync(join(extractDir, 'plugin.json'))) {
    return extractDir;
  }

  const namedDir = join(extractDir, 'antigravity-usage-bar');
  if (existsSync(join(namedDir, 'plugin.json'))) {
    return namedDir;
  }

  try {
    const entries = readdirSync(extractDir, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && entry.name !== '__MACOSX',
    );
    if (entries.length === 1) {
      const candidate = join(extractDir, entries[0].name);
      if (existsSync(join(candidate, 'plugin.json'))) {
        return candidate;
      }
    }
  } catch {
    // Ignore read errors
  }

  return null;
}

export class UpdateManager {
  private readonly dataDir: string;
  private readonly statePath: string;
  private readonly currentVersion: string;
  private state: UpdateStateSnapshot;
  private lastChecksumUrl: string | null = null;
  private lastExpectedSha256: string | null = null;
  private checkInFlight: Promise<UpdateStateSnapshot> | null = null;

  constructor(dataDir: string, currentVersion: string) {
    this.dataDir = dataDir;
    this.statePath = join(dataDir, 'update-state.json');
    this.currentVersion = normalizeVersion(currentVersion);
    this.state = this.load();
  }

  private load(): UpdateStateSnapshot {
    if (existsSync(this.statePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<UpdateStateSnapshot>;
        const latestVersion = typeof parsed.latestVersion === 'string' ? parsed.latestVersion : null;
        const hasUpdate = latestVersion ? compareVersions(latestVersion, this.currentVersion) > 0 : false;
        const status: UpdateStateSnapshot['status'] =
          parsed.status === 'error'
            ? 'error'
            : hasUpdate
              ? 'update_available'
              : latestVersion
                ? 'up_to_date'
                : 'idle';
        return {
          status,
          currentVersion: this.currentVersion,
          latestVersion,
          hasUpdate,
          releaseUrl: typeof parsed.releaseUrl === 'string' ? parsed.releaseUrl : RELEASES_PAGE_URL,
          assetName: typeof parsed.assetName === 'string' ? parsed.assetName : null,
          assetUrl: typeof parsed.assetUrl === 'string' ? parsed.assetUrl : null,
          checkedAtIso: typeof parsed.checkedAtIso === 'string' ? parsed.checkedAtIso : null,
          message: typeof parsed.message === 'string' ? parsed.message : null,
        };
      } catch {
        // Ignore corrupt cache
      }
    }
    return {
      status: 'idle',
      currentVersion: this.currentVersion,
      latestVersion: null,
      hasUpdate: false,
      releaseUrl: RELEASES_PAGE_URL,
      assetName: null,
      assetUrl: null,
      checkedAtIso: null,
      message: null,
    };
  }

  private save(): void {
    try {
      mkdirSync(this.dataDir, { recursive: true });
      writeFileSync(this.statePath, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    } catch {
      // Ignore write errors
    }
  }

  snapshot(): UpdateStateSnapshot {
    return { ...this.state, currentVersion: this.currentVersion };
  }

  async checkIfNeeded(force = false, fetchImpl: typeof fetch = fetch): Promise<UpdateStateSnapshot> {
    const nowMs = Date.now();
    const lastMs = this.state.checkedAtIso ? Date.parse(this.state.checkedAtIso) : 0;

    if (!force && lastMs > 0) {
      const ttl = this.state.status === 'error' ? ERROR_BACKOFF_MS : CHECK_TTL_MS;
      if (nowMs - lastMs < ttl) {
        return this.snapshot();
      }
    }

    if (this.checkInFlight) return this.checkInFlight;

    this.checkInFlight = (async () => {
      const checkedAtIso = new Date().toISOString();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetchImpl(RELEASES_API_URL, {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': 'antigravity-usage-bar',
            },
            signal: controller.signal,
          });
          if (res.ok) {
            const json: unknown = await res.json();
            const parsed = parseGitHubReleasePayload(json, this.currentVersion);
            this.lastChecksumUrl = parsed.checksumUrl;
            this.lastExpectedSha256 = parsed.expectedSha256;
            this.state = {
              status: parsed.hasUpdate ? 'update_available' : 'up_to_date',
              currentVersion: this.currentVersion,
              latestVersion: parsed.latestVersion,
              hasUpdate: parsed.hasUpdate,
              releaseUrl: parsed.releaseUrl,
              assetName: parsed.assetName,
              assetUrl: parsed.assetUrl,
              checkedAtIso,
              message: parsed.hasUpdate
                ? `发现新版本 v${parsed.latestVersion}`
                : `已是最新版本 (v${this.currentVersion})`,
            };
            this.save();
            return this.snapshot();
          }

          // Fallback to HTML redirect check if GitHub API is rate-limited
          const htmlRes = await fetchImpl(`${RELEASES_PAGE_URL}/latest`, {
            redirect: 'follow',
            signal: controller.signal,
          });
          const tagMatch = htmlRes.url?.match(/\/releases\/tag\/v?(\d+(?:\.\d+){2,}(?:[-+][\w.-]+)?)/i);
          if (!tagMatch) {
            throw new Error(`GitHub HTTP ${res.status}`);
          }
          const latestVersion = normalizeVersion(tagMatch[1]);
          const hasUpdate = compareVersions(latestVersion, this.currentVersion) > 0;
          const assetName = `antigravity-usage-bar-v${latestVersion}.zip`;
          const assetUrl = `https://github.com/${GITHUB_REPO}/releases/download/v${latestVersion}/${assetName}`;
          this.lastChecksumUrl = `https://github.com/${GITHUB_REPO}/releases/download/v${latestVersion}/checksums.txt`;
          this.lastExpectedSha256 = null;
          this.state = {
            status: hasUpdate ? 'update_available' : 'up_to_date',
            currentVersion: this.currentVersion,
            latestVersion,
            hasUpdate,
            releaseUrl: htmlRes.url || RELEASES_PAGE_URL,
            assetName,
            assetUrl,
            checkedAtIso,
            message: hasUpdate
              ? `发现新版本 v${latestVersion}`
              : `已是最新版本 (v${this.currentVersion})`,
          };
          this.save();
          return this.snapshot();
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        this.state = {
          ...this.state,
          status: 'error',
          currentVersion: this.currentVersion,
          checkedAtIso,
          message: `检测更新失败: ${err instanceof Error ? err.message : String(err)}`,
        };
        this.save();
        return this.snapshot();
      } finally {
        this.checkInFlight = null;
      }
    })();

    return this.checkInFlight;
  }

  async applyUpdate(
    installDir = defaultPluginInstallDir(),
    fetchImpl: typeof fetch = fetch,
  ): Promise<UpdateStateSnapshot> {
    const latest = await this.checkIfNeeded(true, fetchImpl);
    if (latest.status === 'error') return latest;
    if (!latest.hasUpdate) {
      return {
        ...latest,
        status: 'up_to_date',
        message: `当前已是最新版本 (v${this.currentVersion})`,
      };
    }
    if (!latest.assetUrl || !isAllowedGitHubUrl(latest.assetUrl)) {
      return {
        ...latest,
        status: 'error',
        message: '未找到可用的 Release ZIP 安装包，请打开 Releases 页面下载',
      };
    }

    const tmpRoot = join(this.dataDir, 'tmp-update');
    const zipPath = join(tmpRoot, 'release.zip');
    const extractDir = join(tmpRoot, 'extracted');
    const backupDir = join(tmpRoot, 'backup-prev');
    let touchedInstallDir = false;

    try {
      rmSync(tmpRoot, { recursive: true, force: true });
      mkdirSync(extractDir, { recursive: true });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      let buf: Buffer;
      let checksumHex: string | null = null;
      try {
        const res = await fetchImpl(latest.assetUrl, {
          headers: { 'User-Agent': 'antigravity-usage-bar' },
          redirect: 'follow',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`下载安装包失败 (HTTP ${res.status})`);
        if (res.url && !isAllowedGitHubUrl(res.url)) {
          throw new Error('下载地址重定向到了未授权域名');
        }
        const ab = await res.arrayBuffer();
        if (ab.byteLength === 0 || ab.byteLength > MAX_ZIP_BYTES) {
          throw new Error('安装包大小异常');
        }
        buf = Buffer.from(ab);

        // Verify SHA-256 using metadata already captured by checkIfNeeded (single API call, fail-closed)
        checksumHex = this.lastExpectedSha256;
        if (!checksumHex && this.lastChecksumUrl && isAllowedGitHubUrl(this.lastChecksumUrl)) {
          const chkRes = await fetchImpl(this.lastChecksumUrl, {
            headers: { 'User-Agent': 'antigravity-usage-bar' },
            redirect: 'follow',
            signal: controller.signal,
          });
          if (!chkRes.ok) {
            throw new Error(`获取 SHA-256 校验文件失败 (HTTP ${chkRes.status})，已中止更新`);
          }
          if (chkRes.url && !isAllowedGitHubUrl(chkRes.url)) {
            throw new Error('校验文件重定向到了未授权域名');
          }
          checksumHex = parseChecksumText(await chkRes.text(), latest.assetName ?? '');
        }
      } finally {
        clearTimeout(timer);
      }

      if (!checksumHex) {
        throw new Error('未获取到有效 SHA-256 校验值，已中止更新（请前往 Releases 页面手动校验安装）');
      }
      if (!verifyBufferSha256(buf, checksumHex)) {
        throw new Error('安装包 SHA-256 校验失败，已中止更新');
      }

      writeFileSync(zipPath, buf);

      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath.replace(/'/g, "''")}', '${extractDir.replace(/'/g, "''")}')`,
        ],
        { stdio: 'ignore', timeout: 20_000 },
      );

      const payloadDir = resolveExtractedPluginRoot(extractDir);
      if (!payloadDir) {
        throw new Error('解压包缺少 plugin.json');
      }
      const manifestPath = join(payloadDir, 'plugin.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: string; version?: string };
      if (manifest.name !== 'antigravity-usage-bar') {
        throw new Error('插件包标识不匹配');
      }

      if (existsSync(installDir)) {
        cpSync(installDir, backupDir, { recursive: true, force: true });
      }
      touchedInstallDir = true;
      mkdirSync(installDir, { recursive: true });
      cpSync(payloadDir, installDir, { recursive: true, force: true });

      const nextVer = normalizeVersion(manifest.version || latest.latestVersion || this.currentVersion);
      this.state = {
        status: 'updated',
        currentVersion: nextVer,
        latestVersion: nextVer,
        hasUpdate: false,
        releaseUrl: latest.releaseUrl,
        assetName: latest.assetName,
        assetUrl: latest.assetUrl,
        checkedAtIso: new Date().toISOString(),
        message: `已安装 v${nextVer}${checksumHex ? ' (SHA-256 已校验)' : ''}，Sidecar 正在自动重载（建议稍后重启 Antigravity 完成全部刷新）`,
      };
      this.save();
      return { ...this.state };
    } catch (err) {
      let rollbackNote = '';
      if (touchedInstallDir && existsSync(backupDir)) {
        try {
          cpSync(backupDir, installDir, { recursive: true, force: true });
          rollbackNote = '（已自动回滚至上一版本）';
        } catch {
          rollbackNote = '（自动回滚失败）';
        }
      }
      this.state = {
        ...this.state,
        status: 'error',
        message: `更新失败${rollbackNote}: ${err instanceof Error ? err.message : String(err)}`,
      };
      this.save();
      return this.snapshot();
    } finally {
      try {
        rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
