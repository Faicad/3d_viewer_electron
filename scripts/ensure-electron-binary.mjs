import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

if (process.platform !== 'win32') {
  console.log(`[ensure-electron] skipping on ${process.platform}, only needed on win32`);
  process.exit(0);
}

function findElectronDir() {
  const pnpmDir = join(rootDir, 'node_modules', '.pnpm');
  if (existsSync(pnpmDir)) {
    const entries = readdirSync(pnpmDir);
    const match = entries.find(e => /^electron@\d+\.\d+\.\d+$/.test(e));
    if (match) {
      const dir = join(pnpmDir, match, 'node_modules', 'electron');
      const pkgPath = join(dir, 'package.json');
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
        if (pkg.name === 'electron' && pkg.version) return { dir, version: pkg.version };
      }
    }
  }
  const fallback = join(rootDir, 'node_modules', 'electron');
  if (existsSync(join(fallback, 'package.json'))) {
    const pkg = JSON.parse(readFileSync(join(fallback, 'package.json'), 'utf-8'));
    if (pkg.name === 'electron' && pkg.version) return { dir: fallback, version: pkg.version };
  }
  return null;
}

function getPlatformPath() {
  return 'electron.exe';
}

function isInstalled(electronDir, version) {
  const distVersionPath = join(electronDir, 'dist', 'version');
  const distExePath = join(electronDir, 'dist', getPlatformPath());

  try {
    const distVer = readFileSync(distVersionPath, 'utf-8').replace(/^v/, '').trim();
    if (distVer !== version) return false;
  } catch { return false; }

  return existsSync(distExePath);
}

/**
 * Use electron's own install.js to download and extract the binary.
 * This uses @electron/get with yauzl for extraction, which is more
 * reliable than PowerShell's Expand-Archive on CI runners.
 */
function installViaElectronScript(electronDir) {
  const installScript = join(electronDir, 'install.js');
  if (!existsSync(installScript)) {
    console.error('[ensure-electron] install.js not found in electron package');
    process.exit(1);
  }

  // Set the mirror for Chinese networks (faster download)
  const env = { ...process.env };
  if (!env.ELECTRON_MIRROR) {
    env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/';
  }

  const result = spawnSync(process.execPath, [installScript], {
    stdio: 'inherit',
    env,
    timeout: 180000,
  });

  if (result.status !== 0) {
    console.error(`[ensure-electron] install.js exited with code ${result.status}`);
    process.exit(1);
  }
}

function ensureElectronBinary() {
  const info = findElectronDir();
  if (!info) {
    console.error('[ensure-electron] electron package not found');
    process.exit(1);
  }

  const { dir: electronDir, version } = info;
  console.log(`[ensure-electron] electron ${version} at ${electronDir}`);

  if (isInstalled(electronDir, version)) {
    console.log('[ensure-electron] binary already installed');
    return;
  }

  console.log('[ensure-electron] binary missing, installing via electron install.js...');

  // Write path.txt so electron's index.js can find the executable
  writeFileSync(join(electronDir, 'path.txt'), getPlatformPath());

  // Use electron's own install script which handles download + extraction
  installViaElectronScript(electronDir);

  if (isInstalled(electronDir, version)) {
    console.log('[ensure-electron] installation verified');
  } else {
    console.error('[ensure-electron] installation verification failed');
    // List dist directory for diagnostics
    try {
      const distDir = join(electronDir, 'dist');
      if (existsSync(distDir)) {
        const files = readdirSync(distDir);
        console.error(`[ensure-electron] dist dir has ${files.length} files: ${files.slice(0, 10).join(', ')}${files.length > 10 ? '...' : ''}`);
      } else {
        console.error('[ensure-electron] dist dir does not exist');
      }
    } catch (e) {
      console.error(`[ensure-electron] diagnostic error: ${e}`);
    }
    process.exit(1);
  }
}

ensureElectronBinary();
