'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const DEFAULT_BRIDGE_PORT = 3906;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

function defaultUserDataDir() {
  if (process.env.OPENDECK_USER_DATA) {
    return path.resolve(process.env.OPENDECK_USER_DATA);
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, 'OpenDeck');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'OpenDeck');
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'OpenDeck');
}

function scrubDeckState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clone = JSON.parse(JSON.stringify(raw));
  if (clone.ws && typeof clone.ws === 'object') {
    delete clone.ws.password;
  }
  return clone;
}

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function writeJsonResponse(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

function createDeckBridge({
  userDataDir = defaultUserDataDir(),
  preferredPort = DEFAULT_BRIDGE_PORT,
  version = '',
  onMergeRequest = null,
} = {}) {
  const statePath = path.join(userDataDir, 'deck-state.json');
  const infoPath = path.join(userDataDir, 'control-bridge.json');
  const pendingDir = path.join(userDataDir, 'pending-imports');

  let server = null;
  let boundPort = null;
  let cachedState = null;

  function loadStoredState() {
    if (cachedState) return cachedState;
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      cachedState = scrubDeckState(parsed);
    } catch {
      cachedState = null;
    }
    return cachedState;
  }

  function writeDeckState(rawLayout) {
    const scrubbed = scrubDeckState(rawLayout);
    if (!scrubbed) return null;
    scrubbed.updatedAt = new Date().toISOString();
    cachedState = scrubbed;
    atomicWriteJson(statePath, scrubbed);
    return scrubbed;
  }

  function queuePendingImport(layout, { replaceMatching = false, sourceName = 'cli' } = {}) {
    const scrubbed = scrubDeckState(layout);
    if (!scrubbed || (!Array.isArray(scrubbed.pages) && !Array.isArray(scrubbed.pads))) {
      throw new Error('Layout JSON must contain pages[] or pads[]');
    }
    fs.mkdirSync(pendingDir, { recursive: true });
    const safeName = String(sourceName || 'import').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 40) || 'import';
    const fileName = `${Date.now()}-${process.pid}-${safeName}.json`;
    const filePath = path.join(pendingDir, fileName);
    atomicWriteJson(filePath, {
      layout: scrubbed,
      replaceMatching: Boolean(replaceMatching),
      sourceName: String(sourceName || 'cli'),
      queuedAt: new Date().toISOString(),
    });
    return filePath;
  }

  function consumePendingImports() {
    if (!fs.existsSync(pendingDir)) return [];
    const entries = fs
      .readdirSync(pendingDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.json'))
      .map((d) => d.name)
      .sort();
    const items = [];
    for (const name of entries) {
      const full = path.join(pendingDir, name);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (parsed && parsed.layout) {
          items.push(parsed);
        }
      } catch {}
      try {
        fs.unlinkSync(full);
      } catch {}
    }
    return items;
  }

  async function handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      writeJsonResponse(res, 200, {
        ok: true,
        running: true,
        pid: process.pid,
        port: boundPort,
        version: String(version || ''),
      });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/pages') {
      const state = loadStoredState();
      if (!state) {
        writeJsonResponse(res, 404, { ok: false, error: 'Deck state not synced yet' });
        return;
      }
      writeJsonResponse(res, 200, { ok: true, state });
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/merge-pages') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        writeJsonResponse(res, 400, { ok: false, error: err.message });
        return;
      }
      const layout = scrubDeckState(body?.layout || body);
      if (!layout || (!Array.isArray(layout.pages) && !Array.isArray(layout.pads))) {
        writeJsonResponse(res, 400, { ok: false, error: 'Missing pages[] or pads[]' });
        return;
      }
      if (typeof onMergeRequest !== 'function') {
        writeJsonResponse(res, 503, { ok: false, error: 'Renderer not ready' });
        return;
      }
      try {
        const result = await onMergeRequest({
          layout,
          replaceMatching: Boolean(body?.replaceMatching),
          sourceName: typeof body?.sourceName === 'string' && body.sourceName ? body.sourceName : 'bridge',
        });
        writeJsonResponse(res, 200, { ok: true, ...result });
      } catch (err) {
        writeJsonResponse(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    writeJsonResponse(res, 404, { ok: false, error: 'Not found' });
  }

  function listenOnPort(port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
          if (!res.headersSent) writeJsonResponse(res, 500, { ok: false, error: err.message });
          else res.end();
        });
      });
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        const addr = srv.address();
        resolve({ srv, port: addr && typeof addr === 'object' ? addr.port : port });
      });
    });
  }

  async function start() {
    if (server) return { port: boundPort, statePath, infoPath };
    let started;
    try {
      started = await listenOnPort(preferredPort);
    } catch (err) {
      if (err && err.code === 'EADDRINUSE' && preferredPort !== 0) {
        started = await listenOnPort(0);
      } else {
        throw err;
      }
    }
    server = started.srv;
    boundPort = started.port;
    atomicWriteJson(infoPath, {
      pid: process.pid,
      port: boundPort,
      version: String(version || ''),
      updatedAt: new Date().toISOString(),
    });
    return { port: boundPort, statePath, infoPath };
  }

  async function stop() {
    try {
      if (fs.existsSync(infoPath)) {
        const current = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
        if (current?.pid === process.pid) fs.unlinkSync(infoPath);
      }
    } catch {}
    if (!server) return;
    const srv = server;
    server = null;
    boundPort = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  return {
    start,
    stop,
    writeDeckState,
    loadStoredState,
    queuePendingImport,
    consumePendingImports,
    paths: { userDataDir, statePath, infoPath, pendingDir },
  };
}

module.exports = {
  DEFAULT_BRIDGE_PORT,
  defaultUserDataDir,
  scrubDeckState,
  createDeckBridge,
};
