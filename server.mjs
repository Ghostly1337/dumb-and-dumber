// Der Server (Netcup + Coolify): liefert die Seiten aus public/ aus, prüft das Seitenpasswort
// (middleware.js, /api/login) und führt die Spiele über WebSocket unter /api/ws (lib/hub.mjs).
// Keine Datenbank: Räume leben im Arbeitsspeicher. Ein Neustart beendet laufende Spiele.
//
// Umgebungsvariablen:
//   SITE_PASSWORD   Seitenpasswort (Pflicht, mind. 10 Zeichen)
//   PORT            Standard 3000
//   TRUST_PROXY=1   Nur hinter einem Proxy setzen, der X-Real-IP/X-Forwarded-For selbst setzt
//                   (Coolify/Traefik). Ohne: IP kommt aus der Verbindung, Kopfzeilen werden ignoriert.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { gate } from './middleware.js';
import { handleLogin, COOKIE } from './lib/login-core.mjs';
import { verifySession } from './lib/session.mjs';
import { memoryThrottle } from './lib/throttle.mjs';
import { createHub, HUB_LIMITS } from './lib/hub.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');

// Strenge CSP: Skripte, Styles, Verbindungen nur von der eigenen Seite. Verstöße landen im Log.
export const CSP_STRICT = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
export const CSP_REPORT_PATH = '/api/csp-report';

export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-robots-tag': 'noindex',
  'x-frame-options': 'DENY',
  'content-security-policy': `${CSP_STRICT}; report-uri ${CSP_REPORT_PATH}`,
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'cross-origin-opener-policy': 'same-origin',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2',
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Kopfzeilen der Anfrage; ohne TRUST_PROXY zählt nur die echte Verbindungs-IP. */
export function requestHeaders(req, trustProxy) {
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v == null) continue;
    h.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  if (!trustProxy) {
    h.delete('x-forwarded-for');
    h.set('x-real-ip', req.socket.remoteAddress || 'unknown');
  }
  return h;
}

function plain(res, status, text) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function serveStatic(req, res, pathname) {
  const p = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(PUBLIC, p);
  if (!file.startsWith(PUBLIC + path.sep)) return plain(res, 404, 'Not found');
  let st;
  try { st = fs.statSync(file); } catch (e) { st = null; }
  if (!st || !st.isFile()) return plain(res, 404, 'Not found');
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = { ...SECURITY_HEADERS, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, { ...headers, 'content-length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// CSP-Meldungen ins Server-Log (Coolify → Logs), gekürzt, höchstens 60 pro Minute
const cspLog = { minute: 0, count: 0 };
const short = (v) => (typeof v === 'string' ? v.replace(/[\r\n\t]/g, ' ').split('?')[0].slice(0, 120) : '');
export function logCspReport(text, now = Date.now(), log = console.warn) {
  const minute = Math.floor(now / 60_000);
  if (cspLog.minute !== minute) { cspLog.minute = minute; cspLog.count = 0; }
  if (++cspLog.count > 60) return false;
  let r;
  try { r = JSON.parse(text)['csp-report']; } catch (e) { r = null; }
  if (!r || typeof r !== 'object') return false;
  log(`CSP-Verstoß (blockiert): ${short(r['effective-directive'] || r['violated-directive'])} blockiert=${short(r['blocked-uri'])} seite=${short(r['document-uri'])}`);
  return true;
}

/**
 * Hängt das WebSocket-Spiel an einen HTTP-Server (auch von den Browser-Tests genutzt).
 * authorize(req) → { headers } zum Annehmen oder { status } zum Ablehnen.
 */
export function attachWs(server, hub, authorize) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: HUB_LIMITS.maxFrameBytes, perMessageDeflate: false });
  const alive = new WeakMap();
  server.on('upgrade', async (req, socket, head) => {
    const reject = (status) => {
      socket.write(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] || ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    try {
      if (new URL(req.url, 'http://localhost').pathname !== '/api/ws') return reject(404);
      const auth = await authorize(req);
      if (auth.status) return reject(auth.status);
      wss.handleUpgrade(req, socket, head, async (ws) => {
        alive.set(ws, true);
        ws.on('pong', () => alive.set(ws, true));
        let ready = false;
        const early = [];
        ws.on('message', (data, isBinary) => {
          if (isBinary) return ws.close(4400, 'text only');
          const text = data.toString('utf8');
          if (ready) hub.message(ws, text);
          else if (early.length < 5) early.push(text);
        });
        let gone = false;
        ws.on('close', () => { gone = true; hub.closed(ws); });
        ws.on('error', () => {});
        if (!(await hub.open(ws, auth.headers))) return;
        if (gone) return hub.closed(ws);
        ready = true;
        early.splice(0).forEach((t) => hub.message(ws, t));
      });
    } catch (e) {
      console.error('upgrade failed', e);
      reject(500);
    }
  });
  const timer = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!alive.get(ws)) return ws.terminate();
      alive.set(ws, false);
      try { ws.ping(); } catch (e) {}
    });
    hub.keepalive();
    hub.cleanup();
  }, HUB_LIMITS.keepaliveMs);
  timer.unref?.();
  server.on('close', () => { clearInterval(timer); wss.clients.forEach((ws) => ws.terminate()); });
  return wss;
}

// Gleiche Herkunft für den WebSocket: Fremde Seiten dürfen keine Verbindung mit dem Cookie aufbauen
export function sameOrigin(headers) {
  const origin = headers.get('origin');
  const host = headers.get('host');
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch (e) { return false; }
}

/** Startet den Server. Für Tests: port 0 und eigene Umgebung; gibt { server, port, hub, close } zurück. */
export async function startServer({ port = Number(process.env.PORT) || 3000, host = '0.0.0.0', env = process.env } = {}) {
  const password = env.SITE_PASSWORD;
  const trustProxy = env.TRUST_PROXY === '1';
  const throttle = memoryThrottle();
  const hub = createHub();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const headers = requestHeaders(req, trustProxy);
      const blocked = await gate(new Request(url, { method: req.method, headers }), password);
      if (blocked) {
        const h = { ...SECURITY_HEADERS };
        blocked.headers.forEach((v, k) => { h[k] = v; });
        res.writeHead(blocked.status, h);
        return res.end(Buffer.from(await blocked.arrayBuffer()));
      }
      if (url.pathname === '/api/login') {
        const isPost = req.method === 'POST';
        const raw = isPost ? await readBody(req, 10_000) : Buffer.alloc(0);
        const form = isPost ? new URLSearchParams(raw.toString('utf8')) : null;
        const r = await handleLogin({ method: req.method, headers, form }, { password, throttle });
        res.writeHead(r.status, { ...SECURITY_HEADERS, ...r.headers });
        return res.end(r.body ?? '');
      }
      if (url.pathname === CSP_REPORT_PATH) {
        if (req.method === 'POST') logCspReport((await readBody(req, 20_000)).toString('utf8'));
        res.writeHead(204, SECURITY_HEADERS);
        return res.end();
      }
      if (url.pathname.startsWith('/api/')) return plain(res, 404, 'Not found');
      if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Method not allowed');
      return serveStatic(req, res, url.pathname);
    } catch (e) {
      if (e.status === 413) return plain(res, 413, 'Too large');
      console.error('request failed', e);
      if (!res.headersSent) plain(res, 500, 'Fehler');
      else res.end();
    }
  });

  attachWs(server, hub, async (req) => {
    const headers = requestHeaders(req, trustProxy);
    if (!sameOrigin(headers)) return { status: 403 };
    const cookie = (headers.get('cookie') || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
    let token = null;
    try { token = cookie ? decodeURIComponent(cookie.slice(COOKIE.length + 1)) : null; } catch (e) { token = null; }
    if (!(await verifySession(password, token))) return { status: 401 };
    return { headers };
  });

  await new Promise((r) => server.listen(port, host, r));
  const close = async () => {
    await new Promise((r) => server.close(r));
    server.closeAllConnections?.();
  };
  return { server, port: server.address().port, hub, close };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.SITE_PASSWORD || process.env.SITE_PASSWORD.length < 10) {
    console.error('SITE_PASSWORD fehlt oder ist kürzer als 10 Zeichen. Server startet nicht.');
    process.exit(1);
  }
  const { port } = await startServer();
  console.log(`Dumb and Dumber läuft auf Port ${port}`);
  const stop = () => process.exit(0);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
