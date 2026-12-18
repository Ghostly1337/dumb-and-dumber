// Reaktionen der Zuschauer: Emojis auf den Host-Bildschirm, mit Spam-Schutz und Schalter
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, REACTIONS, REACT_LIMIT } from '../../lib/game.mjs';
import { createHub } from '../../lib/hub.mjs';

function setup() {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const g = createGame({ now: clock.now });
  ['A', 'B', 'C'].forEach((n) => assert.ok(g.join(n, n).ok));
  return { g, clock };
}
const react = (g, id, emoji = REACTIONS[0]) => g.playerAction(id, { op: 'react', emoji });

test('nur Zuschauer und Ausgeschiedene reagieren, nur mit Emojis aus der Liste', () => {
  const { g, clock } = setup();
  g.join('Z', 'Zuschauer');
  assert.ok(react(g, 'A').error, 'in der Lobby nicht');
  g.hostAction({ op: 'start' });
  g.join('Y', 'Später');
  assert.ok(react(g, 'A').error, 'wer mitspielt, reagiert nicht');
  const r = react(g, 'Y', '🔥');
  assert.deepEqual(r, { ok: true, emoji: '🔥', name: 'Später' });
  assert.ok(react(g, 'Y', '<b>x</b>').error);
  assert.ok(react(g, 'Y', 'beliebiger Text').error);
  assert.ok(react(g, 'Y', { toString: () => '😂' }).error);
  // Ausgeschieden: darf jetzt
  g.hostAction({ op: 'kick', id: 'C' });
  clock.advance(10_000);
  assert.ok(react(g, 'C').ok);
  assert.ok(react(g, 'nicht-da').error);
});

test('Reaktionen ändern den Spielstand nicht und tauchen in keiner Sicht auf', () => {
  const { g } = setup();
  g.hostAction({ op: 'start' });
  g.join('Z', 'Zuschauer');
  const seq = g.seq;
  assert.ok(react(g, 'Z').ok);
  assert.equal(g.seq, seq, 'kein neuer Zustand, kein Neuzeichnen');
  const v = JSON.stringify(g.viewFor('player', 'A'));
  assert.ok(!v.includes('reactBucket') && !v.includes('reactRecent'));
  assert.deepEqual(g.viewFor('player', 'Z').reactions, REACTIONS);
});

test('Spam-Schutz: pro Person 5 auf einmal, dann eine alle 1,5 s; pro Raum gedeckelt', () => {
  const { g, clock } = setup();
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 8; i++) g.join('Z' + i, 'Zuschauer ' + i);
  let ok = 0;
  for (let i = 0; i < 20; i++) if (react(g, 'Z0').ok) ok++;
  assert.equal(ok, REACT_LIMIT.burst);
  assert.ok(react(g, 'Z0').dropped, 'zu schnell: still verworfen, keine Fehlermeldung');
  clock.advance(REACT_LIMIT.refillMs);
  assert.ok(react(g, 'Z0').ok);
  // ganzer Raum: höchstens roomMax im Zeitfenster
  clock.advance(REACT_LIMIT.roomWindowMs);
  let room = 0;
  for (let i = 0; i < 8; i++) for (let k = 0; k < 5; k++) if (react(g, 'Z' + i).ok) room++;
  assert.equal(room, REACT_LIMIT.roomMax);
});

test('Host schaltet Reaktionen jederzeit ab und wieder an; Einstellungen in der Lobby behalten das', () => {
  const { g } = setup();
  assert.equal(g.viewFor('host').settings.reactions, true, 'Standard: an');
  assert.ok(g.hostAction({ op: 'reactions', on: false }).ok);
  g.hostAction({ op: 'settings', settings: { lives: 2 } });
  assert.equal(g.viewFor('host').settings.reactions, false, 'Lobby-Einstellungen schalten nicht wieder an');
  g.hostAction({ op: 'start' });
  g.join('Z', 'Zuschauer');
  assert.ok(react(g, 'Z').error);
  assert.equal(g.viewFor('player', 'Z').settings.reactions, false, 'Handy blendet die Leiste aus');
  assert.ok(g.hostAction({ op: 'reactions', on: true }).ok);
  assert.ok(react(g, 'Z').ok);
  assert.ok(g.playerAction('Z', { op: 'reactions', on: false }).error, 'Spieler dürfen nicht schalten');
});

// ---------- über den Hub ----------
function fakeSock() {
  const s = { out: [], closed: null, send(t) { s.out.push(JSON.parse(t)); }, close(code) { s.closed = code; } };
  return s;
}
async function connect(hub, msg) {
  const s = fakeSock();
  await hub.open(s, new Headers({ 'x-real-ip': '1.2.3.4' }));
  await hub.message(s, JSON.stringify(msg));
  return s;
}

test('Hub: Reaktion geht nur an den Host, mit Name; Spieler bekommen nichts davon', async () => {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: 'h'.repeat(30) });
  const room = host.out.find((m) => m.t === 'hello').room;
  const anna = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  await connect(hub, { op: 'join', room, key: 'b'.repeat(30), name: 'Ben' });
  await hub.message(host, JSON.stringify({ op: 'start' }));
  const zoe = await connect(hub, { op: 'join', room, key: 'z'.repeat(30), name: 'Zoe' });
  const before = { anna: anna.out.length, zoe: zoe.out.length };
  await hub.message(zoe, JSON.stringify({ op: 'react', emoji: '😂' }));
  assert.deepEqual(host.out.at(-1), { t: 'react', emoji: '😂', name: 'Zoe' });
  assert.equal(anna.out.length, before.anna, 'Mitspieler bekommen keinen neuen Zustand');
  assert.equal(zoe.out.length, before.zoe);
  // Mitspielerin Anna darf nicht
  await hub.message(anna, JSON.stringify({ op: 'react', emoji: '😂' }));
  assert.equal(anna.out.at(-1).t, 'error');
  assert.equal(host.out.filter((m) => m.t === 'react').length, 1);
});
