// Namensliste vom Host (Wunsch 20.12.2026, wie in Jeopardy): Spieler wählen ihren Namen aus der Liste
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../../lib/game.mjs';
import { createHub } from '../../lib/hub.mjs';

function fakeSock() {
  const s = { out: [], closed: null, send(t) { s.out.push(JSON.parse(t)); }, close(code) { s.closed = code; } };
  return s;
}
const headers = () => new Headers({ 'x-real-ip': '1.2.3.4' });
const last = (s, t) => [...s.out].reverse().find((m) => m.t === t);
const hello = (s) => s.out.find((m) => m.t === 'hello');
async function connect(hub, msg) {
  const s = fakeSock();
  await hub.open(s, headers());
  await hub.message(s, JSON.stringify(msg));
  return s;
}
const key = (c) => c.repeat(30);

test('Host setzt die Liste: gesäubert, ohne Dubletten, höchstens 30', () => {
  const g = createGame();
  assert.deepEqual(g.hostAction({ op: 'roster', names: '  Anna' }), { error: 'Ungültige Namensliste.' });
  g.hostAction({ op: 'roster', names: ['  Anna ', 'anna', '', 'Ben\u202e', 7, 'Clara'] });
  assert.deepEqual(g.viewFor('host').roster.map((x) => x.name), ['Anna', 'Ben', 'Clara']);
  g.hostAction({ op: 'roster', names: Array.from({ length: 50 }, (_, i) => 'P' + i) });
  assert.equal(g.viewFor('host').roster.length, 30);
  g.hostAction({ op: 'roster', names: [] });
  assert.deepEqual(g.viewFor('host').roster, []);
});

test('Mit Liste: nur Namen von der Liste, Schreibweise vom Host, belegte Namen gesperrt', () => {
  const g = createGame();
  g.hostAction({ op: 'roster', names: ['Anna', 'Ben'] });
  const bad = g.join('p1', 'Zoe');
  assert.equal(bad.error, 'Wähle deinen Namen aus der Liste.');
  assert.deepEqual(bad.names, [{ name: 'Anna', free: true }, { name: 'Ben', free: true }]);
  assert.ok(g.join('p1', '').names, 'ohne Namen kommt die Liste zurück');
  assert.deepEqual(g.join('p1', 'anna'), { ok: true });
  assert.equal(g.viewFor('host').players[0].name, 'Anna');
  assert.deepEqual(g.names(), [{ name: 'Anna', free: false }, { name: 'Ben', free: true }]);
  const dup = g.join('p2', 'Anna');
  assert.equal(dup.error, 'Den Namen hat schon jemand.');
  assert.deepEqual(dup.names.map((x) => x.free), [false, true]);
  // Spieler sehen nur, dass es eine Liste gibt, nicht wer frei ist
  assert.equal(g.viewFor('player', 'p1').roster, true);
});

test('Ohne Liste bleibt alles wie vorher (freie Eingabe)', () => {
  const g = createGame();
  assert.deepEqual(g.join('p1', 'Wer auch immer'), { ok: true });
  assert.deepEqual(g.join('p2', ''), { error: 'Bitte einen Namen eingeben.' });
  assert.equal(g.viewFor('player', 'p1').roster, false);
  assert.deepEqual(g.viewFor('host').roster, []);
});

test('Liste nachträglich geändert: Wer schon drin ist, behält seinen Namen beim Wiederkommen', () => {
  const g = createGame();
  g.join('p1', 'Zoe');
  g.hostAction({ op: 'roster', names: ['Anna'] });
  g.setOnline('p1', false);
  assert.deepEqual(g.join('p1', 'Zoe'), { ok: true });
  assert.equal(g.viewFor('host').players[0].name, 'Zoe');
});

test('Spieler gibt in der Lobby seinen Namen frei, im Spiel nicht', () => {
  const g = createGame();
  g.hostAction({ op: 'roster', names: ['Anna', 'Ben', 'Clara'] });
  g.join('p1', 'Anna');
  g.join('p2', 'Ben');
  assert.deepEqual(g.playerAction('p1', { op: 'leave' }), { ok: true });
  assert.equal(g.viewFor('host').players.length, 1);
  assert.deepEqual(g.join('p1', 'Clara'), { ok: true }, 'nicht gesperrt, kann neu wählen');
  g.hostAction({ op: 'start' });
  assert.equal(g.playerAction('p1', { op: 'leave' }).error, 'Das geht nur vor dem Start.');
});

test('Hub: Namen vor dem Beitritt abfragen, falscher Name bekommt die Liste, Freigeben trennt ohne Neuverbinden', async () => {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: key('h') });
  const room = hello(host).room;
  const peek0 = await connect(hub, { op: 'names', room });
  assert.deepEqual(last(peek0, 'names'), { t: 'names', room, names: [] });
  const gone = await connect(hub, { op: 'names', room: 'ZZZZ' === room ? 'YYYY' : 'ZZZZ' });
  assert.equal(last(gone, 'names').missing, true);

  await hub.message(host, JSON.stringify({ op: 'roster', names: ['Anna', 'Ben'] }));
  const peek = await connect(hub, { op: 'names', room });
  assert.deepEqual(last(peek, 'names').names, [{ name: 'Anna', free: true }, { name: 'Ben', free: true }]);
  assert.equal(peek.closed, null, 'Abfrage beendet die Verbindung nicht von selbst');

  const zoe = await connect(hub, { op: 'join', room, key: key('z'), name: 'Zoe' });
  const e = last(zoe, 'error');
  assert.equal(e.fatal, true);
  assert.deepEqual(e.names.map((x) => x.name), ['Anna', 'Ben']);

  const anna = await connect(hub, { op: 'join', room, key: key('a'), name: 'Anna' });
  const annaId = hello(anna).id;
  assert.deepEqual(last(host, 'state').s.roster, [{ name: 'Anna', free: false }, { name: 'Ben', free: true }]);

  await hub.message(anna, JSON.stringify({ op: 'leave' }));
  assert.equal(anna.closed, 4001);
  assert.deepEqual(last(anna, 'left').names.map((x) => x.free), [true, true]);
  assert.equal(last(host, 'state').s.players.length, 0);
  await hub.closed(anna); // darf nichts kaputt machen
  const anna2 = await connect(hub, { op: 'join', room, key: key('a'), name: 'Ben' });
  assert.equal(hello(anna2).id, annaId);
  assert.equal(last(host, 'state').s.players[0].name, 'Ben');
});

test('Hub: Neuer Raumcode nimmt die Namensliste mit', async () => {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: key('h') });
  await hub.message(host, JSON.stringify({ op: 'roster', names: ['Anna', 'Ben'] }));
  await hub.message(host, JSON.stringify({ op: 'newRoom' }));
  assert.deepEqual(last(host, 'state').s.roster.map((x) => x.name), ['Anna', 'Ben']);
});
