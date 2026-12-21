// Wiederbeitritt: Neuladen, Verbindungsabbruch, zweiter Tab, anderes Gerät
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHub } from '../../lib/hub.mjs';

function fakeSock() {
  const s = { out: [], closed: null, send(t) { s.out.push(JSON.parse(t)); }, close(code) { s.closed = code; } };
  return s;
}
const headers = () => new Headers({ 'x-real-ip': '1.2.3.4' });
const lastState = (s) => [...s.out].reverse().find((m) => m.t === 'state').s;
const hello = (s) => s.out.find((m) => m.t === 'hello');

async function connect(hub, msg) {
  const s = fakeSock();
  await hub.open(s, headers());
  await hub.message(s, JSON.stringify(msg));
  return s;
}

// Raum mit Host, Anna und Ben; Spiel läuft, Anna hat schon ein Leben verloren
async function setup() {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: 'h'.repeat(30) });
  const room = hello(host).room;
  const anna = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  const ben = await connect(hub, { op: 'join', room, key: 'b'.repeat(30), name: 'Ben' });
  await hub.message(host, JSON.stringify({ op: 'start' }));
  const annaId = hello(anna).id;
  await hub.message(host, JSON.stringify({ op: 'lives', id: annaId, delta: -1 }));
  return { hub, host, room, anna, ben, annaId };
}

test('Spieler lädt neu: gleicher Platz, gleiche Leben, gleicher Spielstand', async () => {
  const { hub, room, anna, annaId } = await setup();
  await hub.closed(anna);
  const again = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  assert.equal(hello(again).id, annaId);
  const s = lastState(again);
  const me = s.players.find((p) => p.id === annaId);
  assert.equal(me.lives, 2);
  assert.equal(me.spectator, false);
  assert.equal(me.freed, false, 'Freigabe ist verbraucht');
  assert.equal(me.online, true);
  assert.equal(s.phase, 'turn');
  assert.equal(s.players.length, 2);
});

test('Host lädt neu: derselbe Raum, das Spiel läuft weiter', async () => {
  const { hub, host, room } = await setup();
  await hub.closed(host);
  const again = await connect(hub, { op: 'host', room, token: 'h'.repeat(30) });
  assert.equal(hello(again).room, room);
  assert.equal(lastState(again).phase, 'turn');
  assert.equal(lastState(again).players.length, 2);
});

test('zweiter Tab: die alte Verbindung wird mit 4009 beendet und zählt nicht mehr', async () => {
  const { hub, room, anna, annaId } = await setup();
  const tab2 = await connect(hub, { op: 'join', room, key: 'a'.repeat(30) });
  assert.equal(anna.closed, 4009);
  assert.equal(hello(tab2).id, annaId);
  // Das Schließen der alten Verbindung macht Anna nicht offline
  await hub.closed(anna);
  assert.equal(lastState(tab2).players.find((p) => p.id === annaId).online, true);
});

test('neues Gerät mit gleichem Namen übernimmt den Platz eines Offline-Spielers erst nach Freigabe durch den Host', async () => {
  const { hub, host, room, anna, annaId } = await setup();
  await hub.closed(anna);
  // Im laufenden Spiel ist der Platz geschützt (sonst stimmt jemand für einen Freund ab)
  const early = await connect(hub, { op: 'join', room, key: 'n'.repeat(30), name: 'anna' });
  assert.equal(hello(early), undefined);
  assert.match(early.out.at(-1).error, /geschützt/);
  assert.equal(early.out.at(-1).fatal, true);
  // Nur der Host kann freigeben, Spieler nicht
  await hub.message(host, JSON.stringify({ op: 'free', id: annaId }));
  assert.equal(lastState(host).players.find((p) => p.id === annaId).freed, true);
  const phone = await connect(hub, { op: 'join', room, key: 'n'.repeat(30), name: 'anna' });
  assert.equal(hello(phone).id, annaId);
  const s = lastState(phone);
  assert.equal(s.players.length, 2, 'kein zweiter Spieler, kein Zuschauer');
  const me = s.players.find((p) => p.id === annaId);
  assert.equal(me.lives, 2);
  assert.equal(me.spectator, false);
  // Beim nächsten Neuladen auf dem neuen Gerät reicht der Geräteschlüssel
  await hub.closed(phone);
  const again = await connect(hub, { op: 'join', room, key: 'n'.repeat(30), name: 'Anna' });
  assert.equal(hello(again).id, annaId);
  // Das alte Gerät kommt auch noch rein und löst das neue ab
  const old = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  assert.equal(hello(old).id, annaId);
  assert.equal(again.closed, 4009);
});

test('Platz eines Spielers, der online ist, kann niemand übernehmen', async () => {
  const { hub, room } = await setup();
  const evil = await connect(hub, { op: 'join', room, key: 'e'.repeat(30), name: 'Anna' });
  assert.equal(hello(evil), undefined);
  assert.match(evil.out.at(-1).error, /Namen gibt es schon/);
  assert.equal(evil.out.at(-1).fatal, true);
});

test('wer schon mitspielt, kann nicht auf einen anderen Platz wechseln', async () => {
  const { hub, room, anna, ben } = await setup();
  await hub.closed(anna);
  await hub.closed(ben);
  const benAgain = await connect(hub, { op: 'join', room, key: 'b'.repeat(30), name: 'Anna' });
  assert.match(benAgain.out.at(-1).error, /Namen gibt es schon/);
});

test('in der Lobby entfernte Spieler kommen auch mit neuem Gerät nicht über den Namen zurück', async () => {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: 'h'.repeat(30) });
  const room = hello(host).room;
  const anna = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  await hub.message(host, JSON.stringify({ op: 'kick', id: hello(anna).id }));
  const back = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  assert.match(back.out.at(-1).error, /entfernt/);
  // Neues Gerät mit demselben Namen ist ein neuer Spieler (der alte Platz ist weg)
  const fresh = await connect(hub, { op: 'join', room, key: 'f'.repeat(30), name: 'Anna' });
  assert.ok(hello(fresh));
  assert.notEqual(hello(fresh).id, hello(anna).id);
});

test('ping vor der Anmeldung beendet die Verbindung nicht', async () => {
  const hub = createHub();
  const s = fakeSock();
  await hub.open(s, headers());
  await hub.message(s, JSON.stringify({ op: 'ping' }));
  assert.equal(s.out.at(-1).t, 'pong');
  assert.equal(s.closed, null);
});

test('neuer Raumcode: alter Raum zu, Spieler fliegen raus, Einstellungen bleiben', async () => {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: 'h'.repeat(30) });
  const room = hello(host).room;
  await hub.message(host, JSON.stringify({ op: 'settings', settings: { lives: 5 } }));
  const anna = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  await hub.message(host, JSON.stringify({ op: 'newRoom' }));
  const hellos = host.out.filter((m) => m.t === 'hello');
  const neu = hellos[hellos.length - 1].room;
  assert.notEqual(neu, room);
  assert.equal(anna.closed, 4000);
  assert.equal(hub._rooms.has(room), false);
  const s = lastState(host);
  assert.equal(s.players.length, 0);
  assert.equal(s.settings.lives, 5);
  // alter Code geht nicht mehr, neuer schon; Host kommt nach Neuladen in den neuen Raum
  const late = await connect(hub, { op: 'join', room, key: 'c'.repeat(30), name: 'Cem' });
  assert.equal(late.closed, 4000);
  const ben = await connect(hub, { op: 'join', room: neu, key: 'b'.repeat(30), name: 'Ben' });
  assert.equal(hello(ben).room, neu);
  await hub.closed(host);
  const again = await connect(hub, { op: 'host', room: neu, token: 'h'.repeat(30) });
  assert.equal(hello(again).room, neu);
});

test('neuer Raumcode geht auch mitten im Spiel und hebt Sperren auf', async () => {
  const { hub, host, room, anna } = await setup();
  await hub.message(host, JSON.stringify({ op: 'newRoom' }));
  const hellos = host.out.filter((m) => m.t === 'hello');
  const neu = hellos[hellos.length - 1].room;
  assert.notEqual(neu, room);
  assert.equal(anna.closed, 4000);
  assert.equal(lastState(host).phase, 'lobby');
  const again = await connect(hub, { op: 'join', room: neu, key: 'a'.repeat(30), name: 'Anna' });
  assert.equal(hello(again).room, neu);
});

test('Spieler können keinen Platz freigeben, nur der Host', async () => {
  const { hub, room, anna, ben, annaId } = await setup();
  await hub.closed(anna);
  await hub.message(ben, JSON.stringify({ op: 'free', id: annaId }));
  assert.match(ben.out.at(-1).error, /Unbekannte Aktion/);
  const evil = await connect(hub, { op: 'join', room, key: 'e'.repeat(30), name: 'Anna' });
  assert.equal(hello(evil), undefined);
});

test('in der Lobby übernimmt ein neues Gerät den Offline-Platz ohne Freigabe', async () => {
  const hub = createHub();
  const host = await connect(hub, { op: 'host', token: 'h'.repeat(30) });
  const room = hello(host).room;
  const anna = await connect(hub, { op: 'join', room, key: 'a'.repeat(30), name: 'Anna' });
  await hub.closed(anna);
  const phone = await connect(hub, { op: 'join', room, key: 'n'.repeat(30), name: 'Anna' });
  assert.equal(hello(phone).id, hello(anna).id);
});
