import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer, sameOrigin } from '../../server.mjs';
import { pathAllowed } from '../../middleware.js';

const PW = 'test-passwort-123';

async function withServer(fn) {
  const srv = await startServer({ port: 0, host: '127.0.0.1', env: { SITE_PASSWORD: PW } });
  try { await fn(`http://127.0.0.1:${srv.port}`, srv); } finally { await srv.close(); }
}

async function login(base) {
  const r = await fetch(base + '/api/login', {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: PW, next: '/' }),
  });
  assert.equal(r.status, 303);
  return r.headers.get('set-cookie').split(';')[0];
}

function wsClient(base, cookie, origin = base) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/ws', { headers: { cookie, origin } });
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    inbox.push(m);
    waiters.splice(0).forEach((w) => w());
  });
  const next = async (pred) => {
    for (;;) {
      const i = inbox.findIndex(pred);
      if (i >= 0) return inbox.splice(i, 1)[0];
      await new Promise((r) => { waiters.push(r); setTimeout(r, 2000); });
      if (ws.readyState > 1 && !inbox.some(pred)) throw new Error('closed');
    }
  };
  const opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); ws.on('unexpected-response', (q, r) => rej(new Error('status ' + r.statusCode))); });
  return { ws, next, opened, send: (o) => ws.send(JSON.stringify(o)), inbox };
}

test('ohne Login: Login-Seite statt Spiel, API 401, unbekannte Pfade 404', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/host.html');
    assert.equal(r.status, 200);
    assert.match(await r.text(), /Passwort/);
    assert.equal((await fetch(base + '/server.mjs')).status, 404);
    assert.equal((await fetch(base + '/lib/game.mjs')).status, 404);
    assert.equal((await fetch(base + '/package.json')).status, 404);
    assert.equal((await fetch(base + '/css/style.css')).status, 200);
    const font = await fetch(base + '/fonts/shantell-sans.woff2');
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('content-type'), 'font/woff2');
  });
});

test('falsches Passwort wird abgelehnt, richtiges setzt ein HttpOnly-Cookie', async () => {
  await withServer(async (base) => {
    const bad = await fetch(base + '/api/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'falsch' }) });
    assert.match(bad.headers.get('location'), /e=wrong/);
    const r = await fetch(base + '/api/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PW }) });
    assert.match(r.headers.get('set-cookie'), /HttpOnly/);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const page = await fetch(base + '/host.html', { headers: { cookie } });
    assert.match(await page.text(), /host\.js/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  });
});

test('WebSocket nur mit Login und von der eigenen Seite', async () => {
  await withServer(async (base) => {
    await assert.rejects(wsClient(base, '').opened, /401/);
    const cookie = await login(base);
    await assert.rejects(wsClient(base, cookie, 'https://fremd.example').opened, /403/);
    const c = wsClient(base, cookie);
    await c.opened;
    c.ws.close();
  });
});

test('ganzes Spiel über den Server: Host sieht Antwort, Mitspieler erst nach Bewertung', async () => {
  await withServer(async (base) => {
    const cookie = await login(base);
    const host = wsClient(base, cookie);
    await host.opened;
    host.send({ op: 'host', token: 'h'.repeat(30) });
    const { room } = await host.next((m) => m.t === 'hello');
    assert.match(room, /^[A-Z]{4}$/);
    const players = [];
    for (const n of ['Anna', 'Ben']) {
      const p = wsClient(base, cookie);
      await p.opened;
      p.send({ op: 'join', room, key: (n + 'x').repeat(10), name: n });
      p.hello = await p.next((m) => m.t === 'hello');
      players.push(p);
    }
    host.send({ op: 'start' });
    const st = await host.next((m) => m.t === 'state' && m.s.phase === 'turn');
    const first = players.find((p) => p.hello.id === st.s.turnPlayer);
    const other = players.find((p) => p !== first);
    host.send({ op: 'ask', question: 'Was ist 2+2?' });
    await first.next((m) => m.t === 'state' && m.s.phase === 'answer');
    first.send({ op: 'answer', text: 'Fisch' });
    const hs = await host.next((m) => m.t === 'state' && m.s.phase === 'judge');
    assert.equal(hs.s.current.answer, 'Fisch');
    const os = await other.next((m) => m.t === 'state' && m.s.phase === 'judge');
    assert.equal(os.s.current.answer, undefined);
    // Fremde Aktion: Spieler darf nicht bewerten
    other.send({ op: 'judge', ok: true });
    await other.next((m) => m.t === 'error');
    host.send({ op: 'judge', ok: false });
    const rv = await other.next((m) => m.t === 'state' && m.s.phase === 'reveal');
    assert.equal(rv.s.current.answer, 'Fisch');
    assert.equal(rv.s.current.verdict, 'wrong');
    [host, ...players].forEach((c) => c.ws.close());
  });
});

test('Spieler kommt nach Verbindungsabbruch als derselbe zurück, fremder Host kapert nicht', async () => {
  await withServer(async (base) => {
    const cookie = await login(base);
    const host = wsClient(base, cookie);
    await host.opened;
    host.send({ op: 'host', token: 'a'.repeat(30) });
    const { room } = await host.next((m) => m.t === 'hello');
    const key = 'k'.repeat(30);
    const p1 = wsClient(base, cookie);
    await p1.opened;
    p1.send({ op: 'join', room, key, name: 'Cem' });
    const h1 = await p1.next((m) => m.t === 'hello');
    p1.ws.close();
    const p2 = wsClient(base, cookie);
    await p2.opened;
    p2.send({ op: 'join', room, key });
    const h2 = await p2.next((m) => m.t === 'hello');
    assert.equal(h2.id, h1.id);
    const evil = wsClient(base, cookie);
    await evil.opened;
    evil.send({ op: 'host', room, token: 'b'.repeat(30) });
    const eh = await evil.next((m) => m.t === 'hello');
    assert.notEqual(eh.room, room);
    [host, p2, evil].forEach((c) => c.ws.close());
  });
});

test('pathAllowed und sameOrigin', () => {
  assert.ok(pathAllowed('/play.html'));
  assert.ok(pathAllowed('/js/host.js'));
  assert.ok(!pathAllowed('/js/'));
  assert.ok(!pathAllowed('/js/../server.mjs'));
  assert.ok(!pathAllowed('/tests/unit/game.test.mjs'));
  const h = (o) => new Headers({ origin: o, host: 'dumb.praechtigames.de' });
  assert.ok(sameOrigin(h('https://dumb.praechtigames.de')));
  assert.ok(!sameOrigin(h('https://evil.de')));
  assert.ok(!sameOrigin(new Headers({ host: 'x' })));
});

test('Login-Sperre nach zu vielen Fehlversuchen', async () => {
  await withServer(async (base) => {
    let loc = '';
    for (let i = 0; i < 7; i++) {
      const r = await fetch(base + '/api/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'falsch' + i }) });
      loc = r.headers.get('location');
    }
    assert.match(loc, /e=locked/);
    // auch das richtige Passwort hilft während der Sperre nicht
    const r = await fetch(base + '/api/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PW }) });
    assert.match(r.headers.get('location'), /e=locked/);
  });
});

test('Weiterleitung nach dem Login nur auf eigene Seiten', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/api/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PW, next: '//evil.example/x' }) });
    assert.equal(r.headers.get('location'), '/');
  });
});

test('Sicherheits-Header auf jeder Antwort', async () => {
  await withServer(async (base) => {
    for (const p of ['/', '/__login', '/nix']) {
      const r = await fetch(base + p);
      assert.equal(r.headers.get('x-frame-options'), 'DENY', p);
      assert.ok(r.headers.get('content-security-policy'), p);
      assert.equal(r.headers.get('x-robots-tag'), 'noindex', p);
    }
  });
});
