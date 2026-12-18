// Passwort-Sperre vor der ganzen Seite und Liste der Pfade, die überhaupt beantwortet werden.
// server.mjs ruft gate() für jede Anfrage auf (auch für den WebSocket-Aufbau).
//
// Die Login-Seite schickt das Passwort an /api/login (lib/login-core.mjs, mit Sperre pro IP),
// dort wird ein signiertes Cookie gesetzt. Hier wird nur noch dieses Cookie geprüft.
import { verifySession } from './lib/session.mjs';
import { COOKIE, LOGIN_PATH, safeNext } from './lib/login-core.mjs';

const LOGIN_API = '/api/login';
// Styles, Schrift und Icons braucht die Login-Seite selbst; sie enthalten nichts Geheimes.
const PUBLIC_PREFIXES = ['/css/', '/icons/', '/fonts/'];
const LOGIN_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
// Ausgeliefert wird nur, was hier steht (Dateien aus public/). Alles andere antwortet mit 404.
const ALLOWED_FILES = new Set(['/', '/index.html', '/host.html', '/play.html', '/fragen.html', LOGIN_PATH]);
const ALLOWED_PREFIXES = ['/css/', '/js/', '/vendor/', '/icons/', '/fonts/'];
const ALLOWED_API = new Set(['/api/ws', '/api/csp-report', LOGIN_API]);

export function pathAllowed(pathname) {
  if (pathname.includes('..') || pathname.includes('\\') || pathname.includes('//')) return false;
  return ALLOWED_FILES.has(pathname) || ALLOWED_API.has(pathname)
    || ALLOWED_PREFIXES.some((p) => pathname.startsWith(p) && pathname.length > p.length);
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try { return decodeURIComponent(v.join('=')); } catch (e) { return null; }
    }
  }
  return null;
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Fehlertexte nur aus dieser festen Liste (nie aus der URL übernommen)
function errorText(e, seconds) {
  if (e === 'wrong') return 'Falsches Passwort.';
  if (e === 'locked') {
    const s = Math.max(1, Math.min(3600, Number(seconds) || 60));
    return `Zu viele Versuche. Bitte in ${s >= 120 ? Math.ceil(s / 60) + ' Minuten' : s + ' Sekunden'} erneut probieren.`;
  }
  return '';
}

function loginPage(next, error) {
  const html = `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Dumb and Dumber – Passwort</title>
  <link rel="icon" href="/icons/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/css/style.css">
</head>
<body>
  <main class="home">
    <h1 class="logo">Dumb <span>and</span> Dumber</h1>
    <p class="tagline">Privates Spiel. Das Passwort hat der Host.</p>
    <form class="stack" method="post" action="${LOGIN_API}">
      <input type="hidden" name="next" value="${escapeHtml(next)}">
      <label>Passwort <input name="password" type="password" autocomplete="current-password" required autofocus></label>
      <button class="primary big" type="submit">Weiter</button>
      ${error ? `<p class="hint error" role="alert">${escapeHtml(error)}</p>` : ''}
    </form>
  </main>
</body>
</html>`;
  return new Response(html, {
    status: error ? 401 : 200,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex',
      'content-security-policy': LOGIN_CSP, 'x-frame-options': 'DENY',
    },
  });
}

/**
 * Antwort zum Abbrechen der Anfrage, oder undefined zum Durchlassen.
 * @param {Request} request
 * @param {string | undefined} password
 */
export async function gate(request, password) {
  const url = new URL(request.url);
  if (!pathAllowed(url.pathname)) {
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if (PUBLIC_PREFIXES.some((p) => url.pathname.startsWith(p))) return undefined;
  if (url.pathname === LOGIN_API) return undefined; // prüft selbst (mit Sperre pro IP)
  if (!password) return new Response('SITE_PASSWORD ist nicht gesetzt.', { status: 500 });

  if (await verifySession(password, readCookie(request, COOKIE))) {
    return url.pathname === LOGIN_PATH ? Response.redirect(new URL(safeNext(url.searchParams.get('next') || '/'), url), 303) : undefined;
  }
  if (url.pathname.startsWith('/api/')) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (url.pathname === LOGIN_PATH) {
    return loginPage(safeNext(url.searchParams.get('next') || '/'), errorText(url.searchParams.get('e'), url.searchParams.get('s')));
  }
  return loginPage(safeNext(url.pathname + url.search), '');
}
