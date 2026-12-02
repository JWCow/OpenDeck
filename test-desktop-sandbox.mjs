import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(ROOT, 'electron', 'dist');

function resolvePackagedExecutable() {
  if (process.env.OPENDECK_EXE) {
    assert(fs.existsSync(process.env.OPENDECK_EXE), `OPENDECK_EXE not found: ${process.env.OPENDECK_EXE}`);
    return process.env.OPENDECK_EXE;
  }

  const candidates = {
    win32: [path.join(DIST_DIR, 'win-unpacked', 'OpenDeck.exe')],
    darwin: [
      path.join(DIST_DIR, 'mac-arm64', 'OpenDeck.app', 'Contents', 'MacOS', 'OpenDeck'),
      path.join(DIST_DIR, 'mac', 'OpenDeck.app', 'Contents', 'MacOS', 'OpenDeck'),
      path.join(DIST_DIR, 'mac-x64', 'OpenDeck.app', 'Contents', 'MacOS', 'OpenDeck'),
    ],
    linux: [path.join(DIST_DIR, 'linux-unpacked', 'opendeck')],
  }[process.platform] || [];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    `No packaged OpenDeck binary found in ${DIST_DIR}. Run "npm --prefix electron run pack" or "npm run build:desktop" first.`,
  );
}

async function waitForMainWindow(electronApp, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    for (const win of electronApp.windows()) {
      try {
        if (win.url().startsWith('app://opendeck/')) {
          return win;
        }
      } catch {
        // Window may still be initializing or closing (e.g. splash).
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for app://opendeck/ main window`);
}

async function main() {
  const executablePath = resolvePackagedExecutable();
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendeck-desktop-sandbox-'));
  const appDataDir = path.join(sandboxDir, 'appdata');
  const localAppDataDir = path.join(sandboxDir, 'localappdata');
  const homeDir = path.join(sandboxDir, 'home');
  const xdgConfigDir = path.join(sandboxDir, 'xdg-config');
  const userDataDir = path.join(sandboxDir, 'user-data');

  for (const dir of [appDataDir, localAppDataDir, homeDir, xdgConfigDir, userDataDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const launchArgs = [`--user-data-dir=${userDataDir}`];
  if (process.platform === 'linux') {
    launchArgs.push('--no-sandbox');
  }

  const sandboxEnv = {
    ...process.env,
    APPDATA: appDataDir,
    LOCALAPPDATA: localAppDataDir,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: xdgConfigDir,
    // Keep obs-discovery isolated from any local OBS installation.
    OBS_WS_CONFIG: path.join(sandboxDir, 'nonexistent-obs-ws-config.json'),
  };

  console.log(`Launching packaged binary in sandbox: ${executablePath}`);
  console.log(`Sandbox directory: ${sandboxDir}`);

  let electronApp;
  const pageErrors = [];

  try {
    electronApp = await electron.launch({
      executablePath,
      args: launchArgs,
      env: sandboxEnv,
      timeout: 20000,
    });

    const mainWindow = await waitForMainWindow(electronApp, 20000);
    mainWindow.on('pageerror', (err) => {
      pageErrors.push(err?.stack || String(err));
    });

    await mainWindow.waitForSelector('#grid .pad', { timeout: 15000 });

    const state = await mainWindow.evaluate(async () => {
      const bridge = window.opendeckDesktop;
      const obsPortInfo = bridge ? await bridge.getObsPortInfo() : null;
      const updateStatus = bridge?.getUpdateStatus ? await bridge.getUpdateStatus() : undefined;
      return {
        url: window.location.href,
        hasDesktopBridge: Boolean(bridge),
        bridgeVersion: bridge?.version || '',
        hasGetUpdateStatus: typeof bridge?.getUpdateStatus === 'function',
        hasOnUpdateAvailable: typeof bridge?.onUpdateAvailable === 'function',
        updateStatus,
        obsPortInfo,
        hasDeckGlobal: Boolean(window.Deck),
        padCount: document.querySelectorAll('#grid .pad').length,
      };
    });

    assert(state.url.startsWith('app://opendeck/deck.html'), `Unexpected URL: ${state.url}`);
    assert.equal(state.hasDesktopBridge, true, 'Expected window.opendeckDesktop preload bridge');
    assert(state.bridgeVersion.length > 0, 'Expected non-empty opendeckDesktop.version');
    assert.equal(state.hasGetUpdateStatus, true, 'Expected opendeckDesktop.getUpdateStatus');
    assert.equal(state.hasOnUpdateAvailable, true, 'Expected opendeckDesktop.onUpdateAvailable');
    assert(
      state.updateStatus === null || typeof state.updateStatus === 'object',
      'Expected opendeckDesktop.getUpdateStatus to resolve to null or status object',
    );
    assert(state.obsPortInfo && typeof state.obsPortInfo === 'object', 'Expected IPC obsPortInfo response');
    assert.equal(state.hasDeckGlobal, true, 'Expected window.Deck global');
    assert(state.padCount > 0, `Expected rendered pads in #grid, got ${state.padCount}`);
    assert.deepEqual(pageErrors, [], `Uncaught renderer page errors: ${pageErrors.join('\n')}`);

    console.log(
      `DESKTOP SANDBOX OK: ${path.basename(executablePath)} v${state.bridgeVersion} loaded ${state.url} (${state.padCount} pads, 0 errors)`,
    );
  } finally {
    if (electronApp) {
      await Promise.race([
        electronApp.close(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]).catch(() => {});
    }
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
