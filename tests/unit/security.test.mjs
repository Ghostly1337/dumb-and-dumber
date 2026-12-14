// Sicherheitsregeln aus CLAUDE.md, die sich statisch prüfen lassen
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathAllowed } from '../../middleware.js';
import { createHub, HUB_LIMITS } from '../../lib/hub.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const publicFiles = walk(path.join(ROOT, 'public'));
const own = (f) => !f.includes(`${path.sep}vendor${path.sep}`);

test('kein innerHTML, outerHTML, insertAdjacentHTML, document.write oder eval im eigenen Browser-Code', () => {
  for (const f of publicFiles.filter((x) => x.endsWith('.js') && own(x))) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, f);
  }
});

test('HTML ohne Inline-Skripte, on…-Attribute, style-Attribute oder fremde Quellen', () => {
  for (const f of publicFiles.filter((x) => x.endsWith('.html'))) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /<script(?![^>]*\ssrc=)[^>]*>/, f + ': Inline-Skript');
    assert.doesNotMatch(src, /\son[a-z]+=/i, f + ': on…-Attribut');
    assert.doesNotMatch(src, /\sstyle=/i, f + ': style-Attribut');
    assert.doesNotMatch(src, /(src|href)="(https?:)?\/\//i, f + ': fremde Quelle');
  }
  const mw = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  assert.doesNotMatch(mw, /<script/, 'Login-Seite ohne Skripte');
});

test('jede Datei in public/ ist erreichbar, alles außerhalb nicht', () => {
  for (const f of publicFiles) {
    const url = '/' + path.relative(path.join(ROOT, 'public'), f).split(path.sep).join('/');
    if (url.endsWith('.LICENSE')) continue;
    assert.ok(pathAllowed(url), url);
  }
  for (const p of ['/server.mjs', '/middleware.js', '/package.json', '/lib/game.mjs', '/.env', '/Dockerfile', '/CLAUDE.md', '/public/index.html']) {
    assert.ok(!pathAllowed(p), p);
  }
});

test('Dockerfile kopiert alles, was der Server braucht, und läuft nicht als root', () => {
  const df = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  for (const part of ['server.mjs', 'middleware.js', 'lib', 'public']) assert.match(df, new RegExp(part), part);
  assert.match(df, /^USER node$/m);
  assert.match(df, /npm ci --omit=dev/);
});

test('keine Fragen-Dateien im Repo', () => {
  const all = walk(ROOT).filter((f) => !f.includes('node_modules') && !f.includes(`${path.sep}.git${path.sep}`));
  assert.deepEqual(all.filter((f) => /fragen|questions?\.json$|pool\.json$/i.test(path.basename(f)) && !f.endsWith('questions.js')), []);
});

// ---------- Hub: Missbrauch über den WebSocket ----------
function fakeSock() {
  const s = { out: [], closed: null, send(t) { s.out.push(JSON.parse(t)); }, close(code) { s.closed = code; } };
  return s;
}
const headers = (ip = '1.2.3.4') => new Headers({ 'x-real-ip': ip });
const last = (s) => s.out[s.out.length - 1];

test('Hub: Unsinn vor der Anmeldung, kaputtes JSON und zu große Nachrichten werden abgewiesen', async () => {
  const hub = createHub();
  const a = fakeSock();
  await hub.open(a, headers());
  await hub.message(a, '{"op":"answer","text":"x"}');
  assert.ok(last(a).fatal);
  const b = fakeSock();
  await hub.open(b, headers());
  await hub.message(b, 'kein json');
  assert.ok(b.closed);
  const c = fakeSock();
  await hub.open(c, headers());
  await hub.message(c, JSON.stringify({ op: 'host', token: 'x'.repeat(30), pad: 'y'.repeat(HUB_LIMITS.maxFrameBytes) }));
  assert.match(last(c).error, /zu groß/);
});

test('Hub: falsche Raumcodes und Schlüssel, Spieler dürfen keine Host-Aktionen', async () => {
  const hub = createHub();
  const host = fakeSock();
  await hub.open(host, headers());
  await hub.message(host, JSON.stringify({ op: 'host', token: 'h'.repeat(30) }));
  const room = host.out.find((m) => m.t === 'hello').room;
  const bad = fakeSock();
  await hub.open(bad, headers());
  await hub.message(bad, JSON.stringify({ op: 'join', room: 'ZZZZ', key: 'k'.repeat(30), name: 'X' }));
  assert.ok(last(bad).fatal);
  const shortKey = fakeSock();
  await hub.open(shortKey, headers());
  await hub.message(shortKey, JSON.stringify({ op: 'join', room, key: 'kurz', name: 'X' }));
  assert.ok(last(shortKey).fatal);
  const p = fakeSock();
  await hub.open(p, headers());
  await hub.message(p, JSON.stringify({ op: 'join', room, key: 'p'.repeat(30), name: '<img src=x onerror=alert(1)>' }));
  for (const op of ['start', 'kick', 'reset', 'judge', 'settings', 'closeVote']) {
    await hub.message(p, JSON.stringify({ op, id: 'x', ok: true }));
    assert.equal(last(p).t, 'error', op);
  }
  // Name kommt als reiner Text an (escapen macht der Browser per textContent), gekürzt auf 20 Zeichen
  const st = host.out.filter((m) => m.t === 'state').pop();
  assert.equal(st.s.players[0].name.length, 20);
});

test('Hub: Nachrichtenflut wird gebremst, neue Räume pro IP begrenzt', async () => {
  const hub = createHub();
  const host = fakeSock();
  await hub.open(host, headers('9.9.9.9'));
  await hub.message(host, JSON.stringify({ op: 'host', token: 'f'.repeat(30) }));
  for (let i = 0; i < HUB_LIMITS.msgsPerMin + 5; i++) await hub.message(host, '{"op":"ping"}');
  assert.match(last(host).error, /Zu viele/);
  let refused = 0;
  for (let i = 0; i < HUB_LIMITS.newRoomsPerHour + 2; i++) {
    const s = fakeSock();
    await hub.open(s, headers('8.8.8.' + (i % 3)));
    await hub.message(s, JSON.stringify({ op: 'host', token: ('r' + i).padEnd(30, 'x') }));
    if (last(s).fatal) refused++;
  }
  assert.equal(refused, 0, 'verschiedene IPs');
  for (let i = 0; i < HUB_LIMITS.newRoomsPerHour + 2; i++) {
    const s = fakeSock();
    await hub.open(s, headers('7.7.7.7'));
    await hub.message(s, JSON.stringify({ op: 'host', token: ('s' + i).padEnd(30, 'x') }));
    if (last(s).fatal) refused++;
  }
  assert.ok(refused >= 2);
});
