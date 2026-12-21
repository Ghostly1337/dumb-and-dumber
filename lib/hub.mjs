// Verbindet Browser (WebSocket) mit Spielräumen (lib/game.mjs).
//
// Browser → Server (JSON):
//   { op: 'host', room?, token }          Raum anlegen oder als Host zurückkehren
//   { op: 'join', room, key, name? }      als Spieler beitreten / zurückkehren
//   { op: 'names', room }                 vor der Anmeldung: vom Host vorgegebene Namen (für die Auswahl)
//   { op: 'leave' }                       nur Spieler in der Lobby: Namen freigeben, neu wählen
//   { op: 'newRoom' }                     nur Host: neuer Code, alter Raum (auch ein laufendes Spiel) wird geschlossen
//   danach Aktionen, z. B. { op: 'ask', question } (Host) oder { op: 'vote', target } (Spieler)
// Server → Browser:
//   { t: 'hello', role, room, id? }       angemeldet
//   { t: 'state', s }                     eigene Sicht auf das Spiel (nach jeder Änderung)
//   { t: 'error', error, fatal?, names? } Fehlertext für Menschen; fatal = Verbindung wird getrennt;
//                                         names = Namensliste zur Auswahl (falscher/vergebener Name)
//   { t: 'names', room, names, missing? } Antwort auf 'names': [{ name, free }], leer = freie Eingabe
//   { t: 'left', names }                  Platz freigegeben (op 'leave'), Verbindung wird getrennt
//   { t: 'react', emoji, name }           nur an den Host: Reaktion eines Zuschauers (steigt auf)
//
// Ein „Socket“ braucht nur send(text) und close(code, grund); so ist das ohne Netzwerk testbar.
// Spieler-IDs sind ein Hash aus Raum + geheimem Geräteschlüssel: Niemand kann sich als jemand
// anderes ausgeben, und ein Handy kommt nach einem Funkloch als derselbe Spieler zurück.
import { createGame } from './game.mjs';
import { clientKey, rateLimiter } from './throttle.mjs';

export const HUB_LIMITS = {
  maxFrameBytes: 4_000,
  helloTimeoutMs: 10_000,
  msgsPerMin: 240,
  newRoomsPerHour: 20,
  maxRooms: 300,
  maxConnsPerIp: 60,
  maxConns: 2000,
  roomIdleMs: 12 * 3600_000,
  keepaliveMs: 15_000,
};

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // ohne I und O (Verwechslung mit 1 und 0)
const ROOM_RE = /^[A-Z]{4}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;

const send = (sock, obj) => { try { sock.send(JSON.stringify(obj)); } catch (e) { /* weg */ } };

async function sha(text) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const playerIdFor = async (room, key) => (await sha(`dd-player:${room}:${key}`)).slice(0, 20);
const tokenHash = (token) => sha('dd-host:' + token);

export function createHub(opts = {}) {
  const now = opts.now || (() => Date.now());
  const rate = opts.rate || rateLimiter({ now });
  const setTimer = opts.setTimer || ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimer = opts.clearTimer || clearTimeout;
  // code -> { code, hostHash, game, host: sock|null, players: Map(id -> sock), alias: Map(Geräte-ID -> Spieler-ID), timer, lastActive }
  const rooms = new Map();
  const conns = new Map(); // sock -> { ipKey, role, room, id, helloTimer }
  const perIp = new Map();

  function fail(sock, error, fatal = false, extra = null) {
    send(sock, { t: 'error', error, ...(fatal ? { fatal: true } : {}), ...(extra || {}) });
    if (fatal) { try { sock.close(4000, 'error'); } catch (e) {} }
  }

  function newCode() {
    for (let i = 0; i < 50; i++) {
      const a = new Uint8Array(4);
      crypto.getRandomValues(a);
      const code = [...a].map((b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
      if (!rooms.has(code)) return code;
    }
    return null;
  }

  // Jedem Beteiligten seine eigene Sicht schicken und die nächste Frist planen
  function broadcast(r) {
    r.lastActive = now();
    if (r.host) send(r.host, { t: 'state', s: r.game.viewFor('host') });
    r.players.forEach((s, id) => send(s, { t: 'state', s: r.game.viewFor('player', id) }));
    schedule(r);
  }

  function schedule(r) {
    if (r.timer) { clearTimer(r.timer); r.timer = null; }
    const d = r.game.deadline();
    if (!d) return;
    r.timer = setTimer(() => { r.timer = null; if (r.game.tick()) broadcast(r); else schedule(r); }, Math.max(0, d - now()) + 50);
  }

  async function open(sock, headers) {
    const ipKey = await clientKey('ws', headers);
    const n = perIp.get(ipKey) || 0;
    if (conns.size >= HUB_LIMITS.maxConns || n >= HUB_LIMITS.maxConnsPerIp) {
      fail(sock, 'Zu viele Verbindungen.', true);
      return false;
    }
    perIp.set(ipKey, n + 1);
    const c = { ipKey, headers, role: null, room: null, id: null };
    c.helloTimer = setTimer(() => { if (!c.role) fail(sock, 'Zeitüberschreitung.', true); }, HUB_LIMITS.helloTimeoutMs);
    conns.set(sock, c);
    return true;
  }

  function closed(sock) {
    const c = conns.get(sock);
    if (!c) return;
    conns.delete(sock);
    clearTimer(c.helloTimer);
    const n = (perIp.get(c.ipKey) || 1) - 1;
    if (n > 0) perIp.set(c.ipKey, n); else perIp.delete(c.ipKey);
    const r = c.room && rooms.get(c.room);
    if (!r) return;
    if (c.role === 'host' && r.host === sock) { r.host = null; broadcastHostState(r); }
    if (c.role === 'player' && r.players.get(c.id) === sock) {
      r.players.delete(c.id);
      r.game.setOnline(c.id, false);
      broadcast(r);
    }
  }

  function broadcastHostState(r) {
    r.players.forEach((s) => send(s, { t: 'host', online: !!r.host }));
  }

  // Dieselbe Person verbindet sich neu (Neuladen, zweiter Tab, anderes Gerät): die alte Verbindung
  // bekommt Code 4009 und verbindet sich nicht von selbst wieder (sonst werfen sich zwei Tabs ewig raus).
  function replace(old) {
    if (!old) return;
    const oc = conns.get(old);
    if (oc) oc.role = 'replaced';
    try { old.close(4009, 'replaced'); } catch (e) {}
  }

  function makeRoom(hostHash) {
    const code = newCode();
    if (!code) return null;
    const r = { code, hostHash, game: createGame({ now }), host: null, players: new Map(), alias: new Map(), timer: null, lastActive: now() };
    rooms.set(code, r);
    return r;
  }

  function closeRoom(r, reason) {
    if (r.timer) clearTimer(r.timer);
    rooms.delete(r.code);
    r.players.forEach((s) => fail(s, reason, true));
    r.players.clear();
  }

  // Host will einen frischen Code (z. B. jemand wurde aus Versehen gesperrt): neuer leerer Raum
  // mit denselben Einstellungen, alle im alten Raum fliegen raus und treten mit dem neuen Code bei.
  async function onNewRoom(sock, c, old) {
    if (!rate(await clientKey('room', c.headers), HUB_LIMITS.newRoomsPerHour, 3600_000)) {
      return fail(sock, 'Zu viele neue Räume, bitte kurz warten.');
    }
    if (rooms.get(c.room) !== old || old.host !== sock) return;
    const r = makeRoom(old.hostHash);
    if (!r) return fail(sock, 'Kein Raumcode frei.');
    const oldView = old.game.viewFor('host');
    r.game.hostAction({ op: 'settings', settings: oldView.settings });
    r.game.hostAction({ op: 'roster', names: oldView.roster.map((x) => x.name) });
    closeRoom(old, 'Der Host hat einen neuen Raum geöffnet. Bitte den neuen Code eingeben.');
    r.host = sock;
    c.room = r.code;
    send(sock, { t: 'hello', role: 'host', room: r.code });
    broadcast(r);
  }

  // Spieler gibt in der Lobby seinen Namen frei: Platz weg, Verbindung zu, Handy zeigt die Auswahl
  function onLeave(sock, c, r) {
    const res = r.game.leave(c.id);
    if (res.error) return fail(sock, res.error);
    if (r.alias.get(c.device) === c.id) r.alias.delete(c.device);
    r.players.delete(c.id);
    c.role = 'replaced'; // closed() soll den (schon entfernten) Spieler nicht mehr anfassen
    send(sock, { t: 'left', names: r.game.names() });
    try { sock.close(4001, 'left'); } catch (e) {}
    broadcast(r);
  }

  async function onHost(sock, c, m) {
    if (typeof m.token !== 'string' || !TOKEN_RE.test(m.token)) return fail(sock, 'Ungültiger Host-Schlüssel.', true);
    const hash = await tokenHash(m.token);
    if (!conns.has(sock)) return;
    let r = typeof m.room === 'string' && ROOM_RE.test(m.room) ? rooms.get(m.room) : null;
    if (r && r.hostHash !== hash) r = null; // fremder Raum: neuen anlegen statt kapern
    if (!r) {
      if (rooms.size >= HUB_LIMITS.maxRooms) return fail(sock, 'Gerade sind zu viele Räume offen.', true);
      if (!rate(await clientKey('room', c.headers), HUB_LIMITS.newRoomsPerHour, 3600_000)) {
        return fail(sock, 'Zu viele neue Räume, bitte kurz warten.', true);
      }
      r = makeRoom(hash);
      if (!r) return fail(sock, 'Kein Raumcode frei.', true);
    }
    if (r.host !== sock) replace(r.host);
    r.host = sock;
    Object.assign(c, { role: 'host', room: r.code });
    clearTimer(c.helloTimer);
    send(sock, { t: 'hello', role: 'host', room: r.code });
    broadcastHostState(r);
    broadcast(r);
  }

  async function onJoin(sock, c, m) {
    const room = typeof m.room === 'string' ? m.room.trim().toUpperCase() : '';
    if (!ROOM_RE.test(room)) return fail(sock, 'Den Raumcode gibt es nicht.', true);
    if (typeof m.key !== 'string' || !TOKEN_RE.test(m.key)) return fail(sock, 'Ungültiger Geräteschlüssel.', true);
    const device = await playerIdFor(room, m.key);
    if (!conns.has(sock)) return;
    const r = rooms.get(room);
    if (!r) return fail(sock, 'Den Raumcode gibt es nicht.', true);
    let id = r.alias.get(device) || device;
    // Neues Gerät, Name gehört einem Spieler, der gerade offline ist: Platz übernehmen
    // (gleiche Leben, gleicher Stand). Wer schon mitspielt oder entfernt wurde, kann das nicht.
    if (!r.game.has(id) && !r.game.isBanned(id)) {
      const seat = r.game.offlineSeat(m.name);
      if (seat) { r.alias.set(device, seat); id = seat; }
      else if (r.game.lockedSeat(m.name)) {
        return fail(sock, 'Dieser Platz ist im laufenden Spiel geschützt. Bitte den Host, ihn freizugeben, dann nochmal beitreten.', true, { names: r.game.names() });
      }
    }
    const res = r.game.join(id, m.name);
    if (res.error) return fail(sock, res.error, true, res.names ? { names: res.names } : null);
    replace(r.players.get(id) !== sock ? r.players.get(id) : null);
    r.players.set(id, sock);
    Object.assign(c, { role: 'player', room, id, device });
    clearTimer(c.helloTimer);
    send(sock, { t: 'hello', role: 'player', room, id });
    send(sock, { t: 'host', online: !!r.host });
    broadcast(r);
  }

  async function message(sock, text) {
    const c = conns.get(sock);
    if (!c || c.role === 'replaced') return;
    const bytes = typeof text === 'string' ? Buffer.byteLength(text) : text.length;
    if (bytes > HUB_LIMITS.maxFrameBytes) return fail(sock, 'Nachricht zu groß.');
    if (!rate(`ip:${c.ipKey}`, HUB_LIMITS.msgsPerMin * 4, 60_000) || (c.role && !rate(`c:${c.room}:${c.id || 'host'}`, HUB_LIMITS.msgsPerMin, 60_000))) {
      return fail(sock, 'Zu viele Nachrichten, bitte kurz warten.');
    }
    let m;
    try { m = JSON.parse(String(text)); } catch (e) { return fail(sock, 'Ungültige Nachricht.', true); }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return fail(sock, 'Ungültige Nachricht.', true);
    try {
      if (m.op === 'ping') return send(sock, { t: 'pong' }); // auch vor der Anmeldung harmlos
      if (!c.role) {
        if (m.op === 'host') return await onHost(sock, c, m);
        if (m.op === 'join') return await onJoin(sock, c, m);
        if (m.op === 'names') {
          const room = typeof m.room === 'string' ? m.room.trim().toUpperCase() : '';
          const r = ROOM_RE.test(room) && rooms.get(room);
          return send(sock, r ? { t: 'names', room, names: r.game.names() } : { t: 'names', room, names: [], missing: true });
        }
        return fail(sock, 'Bitte zuerst anmelden.', true);
      }
      const r = rooms.get(c.room);
      if (!r) return fail(sock, 'Der Raum ist abgelaufen.', true);
      if (c.role === 'host' && m.op === 'newRoom') return await onNewRoom(sock, c, r);
      if (c.role === 'player' && m.op === 'leave') return onLeave(sock, c, r);
      const before = r.game.seq;
      const res = c.role === 'host' ? r.game.hostAction(m) : r.game.playerAction(c.id, m);
      if (res.error) fail(sock, res.error);
      // Reaktion: nur an den Host, ändert den Spielstand nicht
      if (res.emoji && r.host) send(r.host, { t: 'react', emoji: res.emoji, name: res.name });
      if (r.game.seq !== before) broadcast(r);
    } catch (e) {
      console.error('hub error', e);
      fail(sock, 'Interner Fehler.', true);
    }
  }

  function keepalive() { conns.forEach((c, sock) => { if (c.role) send(sock, { t: 'ka' }); }); }

  function cleanup() {
    const t = now();
    for (const [code, r] of rooms) {
      if (!r.host && !r.players.size && t - r.lastActive > HUB_LIMITS.roomIdleMs) {
        if (r.timer) clearTimer(r.timer);
        rooms.delete(code);
      }
    }
  }

  return { open, message, closed, keepalive, cleanup, _rooms: rooms, _conns: conns };
}
