#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDeckRuntime(rootDir = ROOT) {
  const statePath = path.join(rootDir, 'deck', 'state.js');
  const obsWsPath = path.join(rootDir, 'deck', 'obs-ws.js');
  const stateCode = fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : '';
  const code = fs.readFileSync(obsWsPath, 'utf8');
  const storage = new Map();
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    Map,
    Set,
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Error,
    RegExp,
    Promise,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    location: { search: '', href: 'file:///opendeck/deck.html' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    document: {
      readyState: 'complete',
      documentElement: { dataset: {} },
      getElementById: () => null,
      querySelector: () => null,
      addEventListener: () => {},
    },
    window: {},
  };
  sandbox.window = sandbox;
  if (stateCode) vm.runInNewContext(stateCode, sandbox, { filename: statePath });
  vm.runInNewContext(code, sandbox, { filename: obsWsPath });
  return sandbox.window.Deck;
}

export function validateLayoutObject(raw, { rootDir = ROOT } = {}) {
  const Deck = loadDeckRuntime(rootDir);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Layout must be a JSON object');
  }
  if (raw.ws && typeof raw.ws === 'object' && 'password' in raw.ws && raw.ws.password) {
    throw new Error('ADR-0002 violation: layout JSON must not embed ws.password');
  }
  const migrated = Deck.migrateConfig(raw);
  const rawPages = Array.isArray(raw.pages) && raw.pages.length
    ? raw.pages
    : Array.isArray(raw.decks) && raw.decks.length
      ? raw.decks
      : [{ id: raw.id || 'page-1', name: raw.name || 'Main', cols: raw.cols || 8, rows: raw.rows || 8, pads: raw.pads || [] }];

  const errors = [];
  rawPages.forEach((rawPage, pIdx) => {
    const normPage = migrated.pages[pIdx];
    const pageLabel = rawPage?.name || rawPage?.id || `page[${pIdx}]`;
    if (!normPage) {
      errors.push(`${pageLabel}: dropped during migration`);
      return;
    }
    const rawPads = Array.isArray(rawPage?.pads) ? rawPage.pads : [];
    const limit = normPage.cols * normPage.rows;
    if (rawPads.length > limit) {
      errors.push(`${pageLabel}: ${rawPads.length} pads exceed ${normPage.cols}x${normPage.rows} (${limit})`);
    }
    rawPads.forEach((rawPad, idx) => {
      if (!rawPad || typeof rawPad !== 'object' || rawPad.type === 'none') return;
      const normPad = Deck.normalizePad(rawPad);
      const row = Math.floor(idx / normPage.cols) + 1;
      const col = (idx % normPage.cols) + 1;
      const loc = `${pageLabel} [${row}:${col}]`;
      if (normPad.type !== rawPad.type) {
        errors.push(`${loc}: invalid pad type '${rawPad.type}'`);
        return;
      }
      if (rawPad.type === 'source' && (!normPad.sceneName || !normPad.sourceName)) {
        errors.push(`${loc}: source pad missing sceneName or sourceName`);
      }
      if (rawPad.type === 'macro') {
        const rawSteps = Array.isArray(rawPad.steps) ? rawPad.steps.filter((s) => s && s.type !== 'none') : [];
        if (normPad.steps.length !== rawSteps.length) {
          errors.push(`${loc}: macro dropped ${rawSteps.length - normPad.steps.length} invalid step(s)`);
        }
      }
      if (rawPad.type === 'http' && rawPad.url && !normPad.url) {
        errors.push(`${loc}: invalid http URL '${rawPad.url}'`);
      }
    });
  });

  if (errors.length) {
    throw new Error(`Layout validation failed:\n  ${errors.join('\n  ')}`);
  }
  return migrated;
}

export function validateLayoutFile(filePath, opts = {}) {
  const abs = path.resolve(filePath);
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  return validateLayoutObject(raw, opts);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/validate-layout.mjs <layout.json>');
    process.exit(2);
  }
  const migrated = validateLayoutFile(target);
  const padCount = migrated.pages.reduce((sum, p) => sum + p.pads.filter((pad) => pad.type !== 'none').length, 0);
  console.log(`LAYOUT OK: ${migrated.pages.length} page(s), ${padCount} configured pad(s).`);
}
