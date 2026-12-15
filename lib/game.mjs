// Spiellogik eines Raums, ohne Netzwerk (lib/hub.mjs verbindet sie mit den Browsern).
// Der Server ist die einzige Quelle der Wahrheit: Er führt Reihenfolge, Zeitlimits, Bewertungen,
// Stimmen und Leben. Jeder Browser bekommt nur seine eigene Sicht (viewFor): Stimmen sind geheim.
// Spieler antworten mündlich, es gibt keine getippten Antworten.
//
// Ablauf einer Runde:
//   turn    Host sieht, wer dran ist, und stellt die Frage (mündlich + Text für alle)
//   answer  der Spieler antwortet mündlich, Zeitlimit läuft; der Host kann schon bewerten
//           Joker „Frage tauschen“ (einmal pro Spiel und Spieler): zurück zu „turn“, der Host
//           stellt eine neue Frage aus dem Pool, das Zeitlimit beginnt dann neu
//   judge   Zeit ist um, der Host markiert noch richtig/falsch
//   reveal  alle sehen das Ergebnis (Sound), Host geht weiter
//   … reihum A B C A B C, bis jeder `perPlayer` Fragen hatte
//   vote    alle Lebenden stimmen, wer die dümmste Antwort hatte (nicht für sich selbst)
//   runoff  Gleichstand: Stichwahl nur zwischen den Gleichplatzierten (wieder nicht für sich selbst)
//           Der Host stimmt in beiden Abstimmungen mit, seine Stimme zählt wie eine Spielerstimme.
//   result  meiste Stimmen = ein Leben weg (nach erneutem Gleichstand: alle Gleichplatzierten)
//   over    nur noch einer (oder keiner) übrig

export const LIMITS = {
  maxPlayers: 30,
  nameChars: 20,
  questionChars: 300,
  lives: [1, 9],
  perPlayer: [1, 5],
  answerSec: [5, 120],
  voteSec: [10, 180],
};

// Schlüssel der Host-Stimme in g.votes (Spieler-IDs sind Hex-Hashes, können also nie so heißen)
export const HOST_VOTER = '#host';

export const DEFAULT_SETTINGS = { lives: 3, perPlayer: 2, answerSec: 20, voteSec: 45 };

const clamp = (v, [lo, hi], fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

// Steuerzeichen raus, Leerraum zusammenfassen, kürzen (nach Codepunkten, nicht mitten im Emoji)
export function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, max).join('');
}

export function createGame({ now = () => Date.now() } = {}) {
  const g = {
    settings: { ...DEFAULT_SETTINGS },
    players: [],        // { id, name, lives, out, spectator, online, right, wrong, joker }
    phase: 'lobby',
    round: 0,
    turns: [],          // Spieler-IDs in Reihenfolge A B C A B C
    turnIdx: 0,
    current: null,      // { playerId, question, deadline, verdict }
    history: [],        // Fragen dieser Runde: { playerId, question, verdict }
    votes: new Map(),   // Wähler -> Ziel
    runoff: null,       // bei Stichwahl: IDs der Gleichplatzierten
    voteDeadline: 0,
    result: null,       // { tally: [[id, n]], losers: [id], eliminated: [id] }
    winner: null,
    banned: new Set(),  // in der Lobby entfernte Geräte kommen nicht wieder rein
    seq: 0,             // zählt jede Änderung (Browser spielen Sounds nur einmal pro Ereignis)
    event: null,        // letztes Ereignis für Sounds: { seq, kind: 'right'|'wrong'|'tie'|'life'|'over'|'joker' }
    swapped: null,      // Joker in diesem Zug: { playerId, n } (n zählt jeden Tausch, für den Host)
    swaps: 0,
  };

  const find = (id) => g.players.find((p) => p.id === id);
  const alive = () => g.players.filter((p) => !p.out && !p.spectator);
  // Abstimmung endet von selbst, sobald alle Lebenden und der Host gestimmt haben
  const allVoted = () => g.votes.has(HOST_VOTER) && alive().every((p) => g.votes.has(p.id));
  const changed = (kind) => { g.seq++; if (kind) g.event = { seq: g.seq, kind }; };
  const err = (error) => ({ error });
  const OK = { ok: true };

  function deadline() {
    if (g.phase === 'answer') return g.current.deadline;
    if (g.phase === 'vote') return g.voteDeadline;
    return 0;
  }

  // ---------- Spieler ----------
  function join(id, rawName) {
    const name = cleanText(rawName, LIMITS.nameChars);
    const me = find(id);
    if (g.banned.has(id)) return err('Der Host hat dich aus dem Raum entfernt.');
    if (!name && !me) return err('Bitte einen Namen eingeben.');
    if (name && g.players.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
      return err('Den Namen gibt es schon.');
    }
    if (me) {
      if (name) me.name = name;
      me.online = true;
      changed();
      return OK;
    }
    if (g.players.length >= LIMITS.maxPlayers) return err('Der Raum ist voll.');
    // Wer nach dem Start kommt, schaut zu (sonst hätte er volle Leben gegen angeschlagene Spieler)
    const spectator = g.phase !== 'lobby';
    g.players.push({ id, name, lives: g.settings.lives, out: false, spectator, online: true, right: 0, wrong: 0, joker: true });
    changed();
    return OK;
  }

  // Platz für ein neues Gerät: gleicher Name, aber der Spieler ist gerade offline
  // (z. B. anderer Browser, privates Fenster, Speicher gelöscht). Online-Plätze bleiben geschützt.
  function offlineSeat(rawName) {
    const name = cleanText(rawName, LIMITS.nameChars).toLowerCase();
    const p = name && g.players.find((x) => x.name.toLowerCase() === name);
    return p && !p.online ? p.id : null;
  }

  function setOnline(id, online) {
    const p = find(id);
    if (p && p.online !== online) { p.online = online; changed(); }
  }

  function vote(id, targetId) {
    if (g.phase !== 'vote') return err('Gerade wird nicht abgestimmt.');
    if (id !== HOST_VOTER) {
      const me = find(id);
      if (!me || me.out || me.spectator) return err('Du stimmst in dieser Runde nicht mit ab.');
      if (targetId === id) return err('Für dich selbst kannst du nicht stimmen.');
    }
    const t = find(targetId);
    if (!t || t.out || t.spectator) return err('Für diesen Spieler kann man nicht stimmen.');
    if (g.runoff && !g.runoff.includes(targetId)) return err('In der Stichwahl geht es nur um die Gleichplatzierten.');
    g.votes.set(id, targetId);
    changed();
    if (allVoted()) closeVote();
    return OK;
  }

  // ---------- Host ----------
  function setSettings(s) {
    if (g.phase !== 'lobby') return err('Einstellungen gehen nur vor dem Start.');
    const cur = g.settings;
    g.settings = {
      lives: clamp(s.lives, LIMITS.lives, cur.lives),
      perPlayer: clamp(s.perPlayer, LIMITS.perPlayer, cur.perPlayer),
      answerSec: clamp(s.answerSec, LIMITS.answerSec, cur.answerSec),
      voteSec: clamp(s.voteSec, LIMITS.voteSec, cur.voteSec),
    };
    g.players.forEach((p) => { p.lives = g.settings.lives; });
    changed();
    return OK;
  }

  function start() {
    if (g.phase !== 'lobby') return err('Das Spiel läuft schon.');
    if (alive().length < 2) return err('Es braucht mindestens zwei Spieler.');
    g.players.forEach((p) => { p.lives = g.settings.lives; p.out = false; p.right = 0; p.wrong = 0; p.joker = true; });
    newRound();
    return OK;
  }

  function newRound() {
    if (alive().length <= 1) {
      g.phase = 'over';
      g.winner = alive().length === 1 ? alive()[0].id : null;
      changed('over');
      return;
    }
    g.round++;
    const order = alive().map((p) => p.id);
    g.turns = [];
    for (let k = 0; k < g.settings.perPlayer; k++) g.turns.push(...order);
    g.turnIdx = 0;
    g.current = null;
    g.history = [];
    g.votes = new Map();
    g.runoff = null;
    g.result = null;
    g.swapped = null;
    g.phase = 'turn';
    skipGone();
    changed();
  }

  // Wer inzwischen raus ist (gekickt), wird in der Reihenfolge übersprungen
  function skipGone() {
    while (g.phase === 'turn' && g.turnIdx < g.turns.length) {
      const p = find(g.turns[g.turnIdx]);
      if (p && !p.out && !p.spectator) return;
      g.turnIdx++;
      g.swapped = null;
    }
    if (g.phase === 'turn' && g.turnIdx >= g.turns.length) openVote();
  }

  function ask(rawQuestion) {
    if (g.phase !== 'turn') return err('Gerade kann keine Frage gestellt werden.');
    const question = cleanText(rawQuestion, LIMITS.questionChars);
    g.current = { playerId: g.turns[g.turnIdx], question, deadline: now() + g.settings.answerSec * 1000, verdict: null };
    g.phase = 'answer';
    g.swapped = null;
    changed();
    return OK;
  }

  function judge(ok) {
    if (g.phase !== 'answer' && g.phase !== 'judge') return err('Es gibt gerade keine Antwort zu bewerten.');
    const c = g.current;
    c.verdict = ok ? 'right' : 'wrong';
    const p = find(c.playerId);
    if (p) p[c.verdict]++;
    g.history.push({ playerId: c.playerId, question: c.question, verdict: c.verdict });
    g.phase = 'reveal';
    changed(c.verdict);
    return OK;
  }

  // Joker „Frage tauschen“: einmal pro Spiel. Der Spieler löst ihn selbst aus (nur solange die
  // Zeit läuft), der Host auch für ihn (wenn er „Joker!“ ruft), dann auch noch nach Ablauf der Zeit.
  // Die Frage gilt als nicht gestellt: zurück zu „turn“, der Host stellt eine neue.
  function swap(id, byHost = false) {
    const c = g.current;
    if (!c || (g.phase !== 'answer' && !(byHost && g.phase === 'judge'))) return err('Den Joker gibt es nur, solange die Frage läuft.');
    if (!byHost && c.playerId !== id) return err('Den Joker kannst du nur bei deiner eigenen Frage ziehen.');
    const p = find(c.playerId);
    if (!p || !p.joker) return err('Der Joker ist schon verbraucht.');
    p.joker = false;
    g.swaps++;
    g.swapped = { playerId: p.id, n: g.swaps };
    g.current = null;
    g.phase = 'turn';
    changed('joker');
    return OK;
  }

  // Weiter zur nächsten Frage (oder zur Abstimmung). Im Zug „turn“/„answer“: Spieler überspringen.
  function next() {
    if (g.phase === 'reveal' || g.phase === 'turn' || g.phase === 'answer') {
      g.turnIdx++;
      g.current = null;
      g.swapped = null;
      g.phase = 'turn';
      skipGone();
      changed();
      return OK;
    }
    return err('Gerade geht es nicht weiter.');
  }

  function openVote(runoff = null) {
    g.phase = 'vote';
    g.current = null;
    g.runoff = runoff;
    g.votes = new Map();
    g.voteDeadline = now() + g.settings.voteSec * 1000;
  }

  function closeVote() {
    if (g.phase !== 'vote') return err('Gerade wird nicht abgestimmt.');
    const count = new Map();
    g.votes.forEach((t) => count.set(t, (count.get(t) || 0) + 1));
    const max = Math.max(0, ...count.values());
    const losers = max > 0 ? [...count].filter(([, n]) => n === max).map(([id]) => id) : [];
    const tally = [...count].sort((a, b) => b[1] - a[1]);
    // Erster Gleichstand: Stichwahl zwischen den Gleichplatzierten
    if (losers.length > 1 && !g.runoff) {
      g.firstTally = tally;
      openVote(losers);
      changed('tie');
      return OK;
    }
    const eliminated = [];
    losers.forEach((id) => {
      const p = find(id);
      if (!p) return;
      p.lives = Math.max(0, p.lives - 1);
      if (p.lives === 0) { p.out = true; eliminated.push(id); }
    });
    g.result = { tally, losers, eliminated, runoff: !!g.runoff, firstTally: g.runoff ? g.firstTally : null };
    g.runoff = null;
    g.firstTally = null;
    const left = alive();
    if (left.length <= 1) {
      g.phase = 'over';
      g.winner = left.length === 1 ? left[0].id : null;
      changed('over');
    } else {
      g.phase = 'result';
      changed(losers.length ? 'life' : null);
    }
    return OK;
  }

  function nextRound() {
    if (g.phase !== 'result') return err('Die Runde ist noch nicht vorbei.');
    newRound();
    return OK;
  }

  function kick(id) {
    const i = g.players.findIndex((p) => p.id === id);
    if (i < 0) return err('Spieler nicht gefunden.');
    if (g.phase === 'lobby') { g.players.splice(i, 1); g.banned.add(id); }
    else {
      const p = g.players[i];
      p.out = true;
      p.lives = 0;
      g.votes.delete(id);
      if ((g.phase === 'answer' || g.phase === 'judge') && g.current.playerId === id) { g.phase = 'reveal'; g.current.verdict = null; }
      if (g.phase === 'turn') skipGone();
      if (g.phase === 'vote' && allVoted()) return closeVote();
    }
    changed();
    return OK;
  }

  // Korrektur von Hand (Host hat sich verklickt)
  function adjustLives(id, delta) {
    const p = find(id);
    if (!p || p.spectator || g.phase === 'lobby') return err('Spieler nicht gefunden.');
    p.lives = Math.min(LIMITS.lives[1], Math.max(0, p.lives + (delta > 0 ? 1 : -1)));
    p.out = p.lives === 0;
    changed();
    return OK;
  }

  // Neues Spiel mit denselben Leuten: Zuschauer spielen jetzt mit
  function reset() {
    g.players.forEach((p) => { p.lives = g.settings.lives; p.out = false; p.spectator = false; p.right = 0; p.wrong = 0; p.joker = true; });
    Object.assign(g, { phase: 'lobby', round: 0, turns: [], turnIdx: 0, current: null, history: [], votes: new Map(), runoff: null, result: null, winner: null, swapped: null });
    changed();
    return OK;
  }

  // Zeitlimits: hub ruft tick() zum Ablauf der Frist auf
  function tick() {
    if (g.phase === 'answer' && now() >= g.current.deadline) {
      g.phase = 'judge'; // Zeit um, Host bewertet noch
      changed();
      return true;
    }
    if (g.phase === 'vote' && now() >= g.voteDeadline) { closeVote(); return true; }
    return false;
  }

  // ---------- Sichten ----------
  function publicPlayer(p) {
    return { id: p.id, name: p.name, lives: p.lives, out: p.out, spectator: p.spectator, online: p.online, right: p.right, wrong: p.wrong, joker: p.joker };
  }

  function viewFor(role, id) {
    const host = role === 'host';
    const turnPlayer = g.phase === 'turn' ? g.turns[g.turnIdx] : g.current && g.current.playerId;
    let current = null;
    if (g.current) {
      const c = g.current;
      current = { playerId: c.playerId, question: c.question, verdict: c.verdict, timeUp: g.phase !== 'answer' };
    }
    const v = {
      role, me: host ? null : id, seq: g.seq, now: now(), phase: g.phase, round: g.round, settings: { ...g.settings },
      players: g.players.map(publicPlayer),
      turnPlayer: turnPlayer || null,
      turnNo: Math.min(g.turnIdx + 1, g.turns.length), turnCount: g.turns.length,
      upcoming: g.phase === 'turn' || g.phase === 'reveal' || g.phase === 'answer' || g.phase === 'judge' ? g.turns.slice(g.turnIdx + 1, g.turnIdx + 4) : [],
      current, deadline: deadline(),
      swapped: g.phase === 'turn' && g.swapped ? { ...g.swapped } : null,
      history: g.history.map((h) => ({ playerId: h.playerId, question: h.question, verdict: h.verdict })),
      voters: g.phase === 'vote' ? g.votes.size : 0,
      runoff: g.phase === 'vote' ? g.runoff : null,
      firstTally: g.phase === 'vote' && g.runoff ? g.firstTally : null,
      voterCount: alive().length + 1, // + Host
      result: g.result, winner: g.winner, event: g.event,
    };
    v.myVote = g.votes.get(host ? HOST_VOTER : id) || null;
    return v;
  }

  const hostOps = {
    settings: (m) => setSettings(m.settings || {}),
    start: () => start(),
    ask: (m) => ask(m.question),
    judge: (m) => judge(m.ok === true),
    swap: () => swap(null, true),
    next: () => next(),
    vote: (m) => vote(HOST_VOTER, m.target),
    closeVote: () => closeVote(),
    nextRound: () => nextRound(),
    kick: (m) => kick(m.id),
    lives: (m) => adjustLives(m.id, m.delta),
    reset: () => reset(),
  };

  function hostAction(m) {
    const fn = m && typeof m.op === 'string' && Object.hasOwn(hostOps, m.op) ? hostOps[m.op] : null;
    return fn ? fn(m) : err('Unbekannte Aktion.');
  }

  function playerAction(id, m) {
    if (m && m.op === 'vote') return vote(id, m.target);
    if (m && m.op === 'swap') return swap(id);
    if (m && m.op === 'rename') return join(id, m.name);
    return err('Unbekannte Aktion.');
  }

  return { join, offlineSeat, has: (id) => !!find(id), isBanned: (id) => g.banned.has(id), setOnline, hostAction, playerAction, tick, deadline, viewFor, _g: g, get seq() { return g.seq; } };
}
