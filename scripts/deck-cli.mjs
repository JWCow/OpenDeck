#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { validateLayoutFile } from './validate-layout.mjs';

const require = createRequire(import.meta.url);
const { createDeckBridge } = require('../electron/deck-bridge.cjs');

const USAGE = `Usage:
  node scripts/deck-cli.mjs pages
  node scripts/deck-cli.mjs dump [pageNameOrId]
  node scripts/deck-cli.mjs merge <layout.json> [--replace]`;

async function fetchBridgeJson(bridge, reqPath, init) {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(bridge.paths.infoPath, 'utf8'));
  } catch {
    return null;
  }
  if (!info?.port) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}${reqPath}`, init);
    const data = await res.json();
    return { status: res.status, ok: res.ok, data };
  } catch {
    return null;
  }
}

async function readDeckState(bridge) {
  const live = await fetchBridgeJson(bridge, '/pages');
  if (live?.ok && live.data?.state) {
    return { source: 'live-bridge', state: live.data.state };
  }
  const stored = bridge.loadStoredState();
  if (stored) {
    return { source: 'deck-state.json', state: stored };
  }
  return { source: 'none', state: null };
}

function formatPagesSummary(state) {
  const pages = Array.isArray(state?.pages) ? state.pages : [];
  return pages.map((p) => {
    const configured = Array.isArray(p.pads) ? p.pads.filter((pad) => pad && pad.type !== 'none').length : 0;
    const activeMark = p.id === state.activePageId ? '*' : ' ';
    return `${activeMark} ${p.name} (id=${p.id}, ${p.cols}x${p.rows}, ${configured} pad(s))`;
  });
}

export async function runDeckCli(argv = process.argv.slice(2), opts = {}) {
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return 0;
  }
  const bridge = createDeckBridge({ userDataDir: opts.userDataDir });

  if (cmd === 'pages') {
    const { source, state } = await readDeckState(bridge);
    if (!state) {
      console.error(`No OpenDeck state found at ${bridge.paths.statePath}. Launch OpenDeck Desktop once to sync.`);
      return 1;
    }
    console.log(`Source: ${source} (${state.pages?.length || 0} page(s))`);
    for (const line of formatPagesSummary(state)) console.log(line);
    return 0;
  }

  if (cmd === 'dump') {
    const target = argv[1];
    const { state } = await readDeckState(bridge);
    if (!state) {
      console.error(`No OpenDeck state found at ${bridge.paths.statePath}.`);
      return 1;
    }
    if (!target) {
      console.log(JSON.stringify(state, null, 2));
      return 0;
    }
    const page = (state.pages || []).find(
      (p) => p.id === target || String(p.name || '').toLowerCase() === target.toLowerCase()
    );
    if (!page) {
      console.error(`Page "${target}" not found.`);
      return 1;
    }
    console.log(JSON.stringify(page, null, 2));
    return 0;
  }

  if (cmd === 'merge') {
    const fileArg = argv[1];
    if (!fileArg) {
      console.error(USAGE);
      return 2;
    }
    const replaceMatching = argv.includes('--replace');
    const absPath = path.resolve(fileArg);
    validateLayoutFile(absPath);
    const layout = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    const sourceName = path.basename(absPath);

    const live = await fetchBridgeJson(bridge, '/merge-pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layout, replaceMatching, sourceName }),
    });
    if (live?.ok) {
      console.log(`Merged live into running OpenDeck (${live.data.pages?.length || 0} page(s)).`);
      return 0;
    }
    if (live && !live.ok) {
      console.error(`OpenDeck bridge error (${live.status}): ${live.data?.error || 'unknown'}`);
      return 1;
    }
    const queuedPath = bridge.queuePendingImport(layout, { replaceMatching, sourceName });
    console.log(`OpenDeck is not running; queued import at ${queuedPath} (applies automatically on next launch).`);
    return 0;
  }

  console.error(USAGE);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runDeckCli().then((code) => process.exit(code));
}
