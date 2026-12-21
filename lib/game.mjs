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
//
// Modus „Alle tippen“ (settings.mode = 'typed', Wunsch 20.12.2026): Statt reihum bekommen alle
// Lebenden gleichzeitig dieselbe Frage und tippen ihre Antwort ein. Runden, Leben und Abstimmung
// bleiben gleich, `perPlayer` ist dann die Zahl der Fragen pro Runde. Ablauf je Frage:
//   turn    Host wählt die Frage
//   answer  alle tippen (eine Antwort, danach fest), Zeitlimit läuft; wer fertig ist, sieht
//           nur, wer schon abgegeben hat, nie fremde Antworten
//   judge   Zeit um (oder alle fertig, oder Host beendet): Host sieht alle Antworten und
//           markiert jede richtig/falsch (leere sind schon falsch)
//   reveal  alle sehen alle Antworten mit Haken/Durchstreichen
// Den Joker gibt es in diesem Modus nicht (alle haben dieselbe Frage).
//
// Namensliste (Wunsch 20.12.2026, wie in Jeopardy): Der Host kann Spielernamen vorgeben
// (g.roster). Dann wählen Spieler beim Beitritt einen Namen aus der Liste statt ihn zu tippen;
// Namen, die gerade jemand verbunden benutzt, sind gesperrt. Leere Liste = jeder tippt frei.
// In der Lobby kann ein Spieler seinen Namen wieder freigeben (op 'leave'), falls er sich verwählt hat.
//
// Reaktionen: Zuschauer und Ausgeschiedene schicken Emojis aus einer festen Liste, die auf dem
// Host-Bildschirm aufsteigen. Sie ändern den Spielstand nicht (kein seq) und gehen nur an den Host.

export const LIMITS = {
  maxPlayers: 30,
  nameChars: 20,
  questionChars: 300,
  lives: [1, 9],
  perPlayer: [1, 5],
  answerSec: [5, 120],
  voteSec: [10, 180],
  answerChars: 100,
};

export const MODES = ['oral', 'typed'];

// Schlüssel der Host-Stimme in g.votes (Spieler-IDs sind Hex-Hashes, können also nie so heißen)
export const HOST_VOTER = '#host';

export const DEFAULT_SETTINGS = { lives: 3, perPlayer: 2, answerSec: 20, voteSec: 45, reactions: true, mode: 'oral' };

// Feste Auswahl: niemand kann beliebigen Text auf den Hauptbildschirm schicken
export const REACTIONS = ['😂', '👏', '😱', '🤦', '🤡', '🔥'];
// Spam-Schutz pro Person (Eimer mit Marken): 5 auf einmal, dann eine alle 1,5 s;
// pro Raum höchstens 12 in 3 Sekunden, damit 25 Zuschauer den Bildschirm nicht zuschütten
export const REACT_LIMIT = { burst: 5, refillMs: 1500, roomMax: 12, roomWindowMs: 3000 };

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
    reactBucket: new Map(), // Spieler-ID -> { tokens, at }
    reactRecent: [],        // Zeitpunkte der letzten Reaktionen im Raum
    roster: [],             // vom Host vorgegebene Namen (leer = freie Eingabe)
    freed: new Set(),       // im laufenden Spiel vom Host freigegebene Offline-Plätze (neues Gerät darf übernehmen)
  };

  const find = (id) => g.players.find((p) => p.id === id);
  const alive = () => g.players.filter((p) => !p.out && !p.spectator);
  // Abstimmung endet von selbst, sobald alle Lebenden und der Host gestimmt haben
  // Abstimmen dürfen alle Mitspieler, auch Ausgeschiedene (Wunsch 20.12.2026), nur Zuschauer nicht.
  // Ausgeschiedene, die offline sind, hält die Abstimmung nicht auf.
  const voters = () => g.players.filter((p) => !p.spectator && (!p.out || p.online));
  const allVoted = () => g.votes.has(HOST_VOTER) && voters().every((p) => g.votes.has(p.id));
  const changed = (kind) => { g.seq++; if (kind) g.event = { seq: g.seq, kind }; };
  const typed = () => g.settings.mode === 'typed';
  const err = (error) => ({ error });
  const OK = { ok: true };

  function deadline() {
    if (g.phase === 'answer') return g.current.deadline;
    if (g.phase === 'vote') return g.voteDeadline;
    return 0;
  }

  // ---------- Spieler ----------
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  // Namensliste für die Auswahl am Handy: frei = gerade nicht von einem verbundenen Spieler belegt
  // (wer offline ist, gibt seinen Platz frei, siehe offlineSeat)
  const names = () => g.roster.map((n) => ({ name: n, free: !g.players.some((p) => p.online && same(p.name, n)) }));
  const pickErr = (error) => ({ error, names: names() });

  function join(id, rawName) {
    let name = cleanText(rawName, LIMITS.nameChars);
    const me = find(id);
    if (g.banned.has(id)) return err('Der Host hat dich aus dem Raum entfernt.');
    if (g.roster.length && name) {
      const hit = g.roster.find((n) => same(n, name));
      if (hit) name = hit; // Schreibweise vom Host
      else if (me) name = ''; // Rückkehr mit altem Namen, der nicht mehr auf der Liste steht: behalten
      else return pickErr('Wähle deinen Namen aus der Liste.');
    }
    if (!name && !me) return g.roster.length ? pickErr('Wähle deinen Namen aus der Liste.') : err('Bitte einen Namen eingeben.');
    if (name && g.players.some((p) => p.id !== id && same(p.name, name))) {
      return g.roster.length ? pickErr('Den Namen hat schon jemand.') : err('Den Namen gibt es schon.');
    }
    if (me) {
      if (name) me.name = name;
      me.online = true;
      g.freed.delete(id); // zurück (altes oder neues Gerät): Freigabe verbraucht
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
  // Im laufenden Spiel nur, wenn der Host den Platz freigegeben hat (op 'free'): sonst könnte jemand
  // mit einem zweiten Handy für einen Freund abstimmen, während dessen Handy offline ist.
  const seatByName = (rawName) => {
    const name = cleanText(rawName, LIMITS.nameChars).toLowerCase();
    const p = name && g.players.find((x) => x.name.toLowerCase() === name);
    return p && !p.online ? p : null;
  };
  function offlineSeat(rawName) {
    const p = seatByName(rawName);
    return p && (g.phase === 'lobby' || g.freed.has(p.id)) ? p.id : null;
  }
  /** Offline-Platz mit diesem Namen, den der Host im laufenden Spiel (noch) nicht freigegeben hat. */
  function lockedSeat(rawName) {
    const p = seatByName(rawName);
    return !!p && g.phase !== 'lobby' && !g.freed.has(p.id);
  }

  function free(id) {
    const p = find(id);
    if (!p) return err('Spieler nicht gefunden.');
    if (g.phase === 'lobby') return err('In der Lobby ist der Platz ohnehin frei.');
    if (p.online) return err('Der Spieler ist gerade verbunden.');
    g.freed.add(id);
    changed();
    return OK;
  }

  // Spieler gibt in der Lobby seinen Platz frei (falsch gewählter Name), ohne gesperrt zu werden
  function leave(id) {
    if (g.phase !== 'lobby') return err('Das geht nur vor dem Start.');
    const i = g.players.findIndex((p) => p.id === id);
    if (i < 0) return err('Spieler nicht gefunden.');
    g.players.splice(i, 1);
    changed();
    return OK;
  }

  function setOnline(id, online) {
    const p = find(id);
    if (p && p.online !== online) {
      p.online = online;
      changed();
      if (g.phase === 'vote' && allVoted()) closeVote();
      maybeCloseAnswers();
    }
  }

  function vote(id, targetId) {
    if (g.phase !== 'vote') return err('Gerade wird nicht abgestimmt.');
    if (id !== HOST_VOTER) {
      const me = find(id);
      if (!me || me.spectator) return err('Du stimmst in dieser Runde nicht mit ab.');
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
      reactions: typeof s.reactions === 'boolean' ? s.reactions : cur.reactions,
      mode: MODES.includes(s.mode) ? s.mode : cur.mode,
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
    // Reihum: A B C A B C. Alle tippen: eine Frage für alle, `perPlayer` Fragen pro Runde.
    for (let k = 0; k < g.settings.perPlayer; k++) g.turns.push(...(typed() ? [null] : order));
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
    while (g.phase === 'turn' && g.turnIdx < g.turns.length && !typed()) {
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
    if (typed() && !question) return err('Bitte erst eine Frage eintragen.');
    g.current = { playerId: g.turns[g.turnIdx], question, deadline: now() + g.settings.answerSec * 1000, verdict: null };
    if (typed()) {
      // wer jetzt lebt, antwortet; Antworten und Bewertungen pro Spieler
      g.current.answers = new Map(alive().map((p) => [p.id, { text: null, verdict: null }]));
    }
    g.phase = 'answer';
    g.swapped = null;
    changed();
    return OK;
  }

  function judge(ok) {
    if (typed()) return err('Im Modus „Alle tippen“ wird jede Antwort einzeln bewertet.');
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
    if (typed()) return err('Den Joker gibt es nur im Modus „Reihum“.');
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
    if (g.phase === 'reveal' || g.phase === 'turn' || (g.phase === 'answer' && !typed())) {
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

  // ---------- Modus „Alle tippen“ ----------
  // Alle, die online sind, haben abgegeben: nicht auf die Zeit warten
  function allAnswered() {
    const a = g.current.answers;
    return [...a].every(([id, x]) => x.text !== null || !(find(id) || {}).online);
  }
  function maybeCloseAnswers() {
    if (typed() && g.phase === 'answer' && allAnswered()) closeAnswers();
  }
  // Abgabe zu: leere Antworten sind falsch, der Host bewertet den Rest
  function closeAnswers() {
    g.current.answers.forEach((x) => { if (!x.text) { x.text = ''; x.verdict = 'wrong'; } });
    g.phase = 'judge';
    changed();
  }

  function answer(id, raw) {
    if (!typed()) return err('Antworten werden in diesem Modus laut gesagt.');
    if (g.phase !== 'answer') return err('Gerade kann man nicht antworten.');
    const a = g.current.answers.get(id);
    if (!a) return err('Du antwortest bei dieser Frage nicht mit.');
    if (a.text !== null) return err('Deine Antwort ist schon abgegeben.');
    const text = cleanText(raw, LIMITS.answerChars);
    if (!text) return err('Bitte erst etwas eintippen.');
    a.text = text;
    changed();
    maybeCloseAnswers();
    return OK;
  }

  function endAnswers() {
    if (!typed() || g.phase !== 'answer') return err('Gerade läuft keine Frage.');
    closeAnswers();
    return OK;
  }

  // Host markiert Antworten (eine oder mehrere auf einmal; umentscheiden geht bis zum Auflösen)
  function mark(ids, ok) {
    if (!typed() || g.phase !== 'judge') return err('Gerade gibt es nichts zu bewerten.');
    const list = (Array.isArray(ids) ? ids : [ids]).slice(0, LIMITS.maxPlayers).map((id) => g.current.answers.get(id));
    if (!list.length || list.some((a) => !a)) return err('Spieler nicht gefunden.');
    list.forEach((a) => { a.verdict = ok ? 'right' : 'wrong'; });
    changed();
    return OK;
  }

  function revealAll() {
    if (!typed() || g.phase !== 'judge') return err('Gerade gibt es nichts aufzulösen.');
    const c = g.current;
    if ([...c.answers.values()].some((x) => !x.verdict)) return err('Erst alle Antworten bewerten.');
    let right = 0;
    c.answers.forEach((x, id) => {
      const p = find(id);
      if (p) p[x.verdict]++;
      if (x.verdict === 'right') right++;
      g.history.push({ playerId: id, question: c.question, verdict: x.verdict, answer: x.text });
    });
    c.rightCount = right;
    g.phase = 'reveal';
    // Sound: jeder hört seine eigene Bewertung (viewFor setzt revealSound)
    changed('reveal');
    return OK;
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
      if (typed() && g.current && g.current.answers && g.phase !== 'reveal') g.current.answers.delete(id);
      if (!typed() && (g.phase === 'answer' || g.phase === 'judge') && g.current.playerId === id) { g.phase = 'reveal'; g.current.verdict = null; }
      maybeCloseAnswers();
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

  // Namensliste setzen (jederzeit): Leerzeichen säubern, Dubletten und Leeres raus, höchstens 30
  function setRoster(list) {
    if (!Array.isArray(list)) return err('Ungültige Namensliste.');
    const out = [];
    for (const raw of list.slice(0, 200)) {
      const n = cleanText(raw, LIMITS.nameChars);
      if (n && !out.some((x) => same(x, n))) out.push(n);
      if (out.length >= LIMITS.maxPlayers) break;
    }
    g.roster = out;
    changed();
    return OK;
  }

  // Reaktionen an/aus: geht jederzeit, auch mitten im Spiel
  function setReactions(on) {
    g.settings.reactions = on === true;
    changed();
    return OK;
  }

  // Wer darf reagieren? Nur wer gerade nicht selbst spielt: Zuschauer und Ausgeschiedene.
  function canReact(id) {
    const p = find(id);
    return !!p && g.phase !== 'lobby' && (p.spectator || p.out);
  }

  // Reaktion prüfen. Ergebnis { ok, emoji, name } für den Host, { dropped } bei Spam (still verwerfen),
  // { error } wenn es gar nicht erlaubt ist.
  function react(id, raw) {
    if (!g.settings.reactions) return err('Reaktionen sind gerade aus.');
    if (!canReact(id)) return err('Reagieren können nur Zuschauer und Ausgeschiedene.');
    const emoji = REACTIONS.includes(raw) ? raw : null;
    if (!emoji) return err('Diese Reaktion gibt es nicht.');
    const t = now();
    const b = g.reactBucket.get(id) || { tokens: REACT_LIMIT.burst, at: t };
    b.tokens = Math.min(REACT_LIMIT.burst, b.tokens + (t - b.at) / REACT_LIMIT.refillMs);
    b.at = t;
    g.reactBucket.set(id, b);
    g.reactRecent = g.reactRecent.filter((x) => t - x < REACT_LIMIT.roomWindowMs);
    if (b.tokens < 1 || g.reactRecent.length >= REACT_LIMIT.roomMax) return { dropped: true };
    b.tokens -= 1;
    g.reactRecent.push(t);
    return { ok: true, emoji, name: find(id).name };
  }

  // Neues Spiel mit denselben Leuten: Zuschauer spielen jetzt mit
  function reset() {
    g.players.forEach((p) => { p.lives = g.settings.lives; p.out = false; p.spectator = false; p.right = 0; p.wrong = 0; p.joker = true; });
    g.freed.clear();
    Object.assign(g, { phase: 'lobby', round: 0, turns: [], turnIdx: 0, current: null, history: [], votes: new Map(), runoff: null, result: null, winner: null, swapped: null });
    changed();
    return OK;
  }

  // Zeitlimits: hub ruft tick() zum Ablauf der Frist auf
  function tick() {
    if (g.phase === 'answer' && now() >= g.current.deadline) {
      if (typed()) closeAnswers(); // Abgabe zu, Host bewertet alle
      else { g.phase = 'judge'; changed(); } // Zeit um, Host bewertet noch
      return true;
    }
    if (g.phase === 'vote' && now() >= g.voteDeadline) { closeVote(); return true; }
    return false;
  }

  // ---------- Sichten ----------
  function publicPlayer(p) {
    return { id: p.id, name: p.name, lives: p.lives, out: p.out, spectator: p.spectator, online: p.online, right: p.right, wrong: p.wrong, joker: p.joker, freed: g.freed.has(p.id) };
  }

  function viewFor(role, id) {
    const host = role === 'host';
    const turnPlayer = g.phase === 'turn' ? g.turns[g.turnIdx] : g.current && g.current.playerId;
    let current = null;
    if (g.current) {
      const c = g.current;
      current = { playerId: c.playerId, question: c.question, verdict: c.verdict, timeUp: g.phase !== 'answer' };
      if (c.answers) {
        // Wer schon abgegeben hat, sehen alle. Die Texte sieht der Host erst ab „judge“,
        // Spieler und Zuschauer erst bei „reveal“; vorher nur die eigene Antwort.
        const open = g.phase === 'reveal' || (host && g.phase === 'judge');
        current.answers = [...c.answers].map(([pid, x]) => ({
          playerId: pid,
          done: !!x.text,
          text: open || pid === id ? x.text : null,
          verdict: open || (pid === id && g.phase === 'reveal') ? x.verdict : null,
        }));
      }
    }
    const v = {
      role, me: host ? null : id, seq: g.seq, now: now(), phase: g.phase, round: g.round, settings: { ...g.settings },
      players: g.players.map(publicPlayer),
      turnPlayer: turnPlayer || null,
      turnNo: Math.min(g.turnIdx + 1, g.turns.length), turnCount: g.turns.length,
      upcoming: typed() ? [] : g.phase === 'turn' || g.phase === 'reveal' || g.phase === 'answer' || g.phase === 'judge' ? g.turns.slice(g.turnIdx + 1, g.turnIdx + 4) : [],
      current, deadline: deadline(),
      swapped: g.phase === 'turn' && g.swapped ? { ...g.swapped } : null,
      history: g.history.map((h) => ({ playerId: h.playerId, question: h.question, verdict: h.verdict, ...(h.answer !== undefined ? { answer: h.answer } : {}) })),
      voters: g.phase === 'vote' ? g.votes.size : 0,
      runoff: g.phase === 'vote' ? g.runoff : null,
      firstTally: g.phase === 'vote' && g.runoff ? g.firstTally : null,
      voterCount: voters().length + 1, // + Host
      result: g.result, winner: g.winner, event: g.event,
      reactions: REACTIONS,
      roster: host ? names() : g.roster.length > 0,
    };
    v.myVote = g.votes.get(host ? HOST_VOTER : id) || null;
    if (g.phase === 'reveal' && g.current && g.current.answers) {
      // Sound bei der Auflösung: eigene Bewertung; Host und Zuschauer: was überwiegt
      const mine = !host && g.current.answers.get(id);
      const n = g.current.answers.size;
      v.revealSound = mine ? mine.verdict : g.current.rightCount * 2 >= n && n ? 'right' : 'wrong';
    }
    return v;
  }

  const hostOps = {
    settings: (m) => setSettings(m.settings || {}),
    start: () => start(),
    ask: (m) => ask(m.question),
    judge: (m) => judge(m.ok === true),
    mark: (m) => mark(Array.isArray(m.ids) ? m.ids : m.id, m.ok === true),
    endAnswers: () => endAnswers(),
    reveal: () => revealAll(),
    swap: () => swap(null, true),
    next: () => next(),
    vote: (m) => vote(HOST_VOTER, m.target),
    closeVote: () => closeVote(),
    nextRound: () => nextRound(),
    kick: (m) => kick(m.id),
    free: (m) => free(m.id),
    lives: (m) => adjustLives(m.id, m.delta),
    reset: () => reset(),
    reactions: (m) => setReactions(m.on),
    roster: (m) => setRoster(m.names),
  };

  function hostAction(m) {
    const fn = m && typeof m.op === 'string' && Object.hasOwn(hostOps, m.op) ? hostOps[m.op] : null;
    return fn ? fn(m) : err('Unbekannte Aktion.');
  }

  function playerAction(id, m) {
    if (m && m.op === 'vote') return vote(id, m.target);
    if (m && m.op === 'swap') return swap(id);
    if (m && m.op === 'answer') return answer(id, m.text);
    if (m && m.op === 'rename') return join(id, m.name);
    if (m && m.op === 'react') return react(id, m.emoji);
    if (m && m.op === 'leave') return leave(id);
    return err('Unbekannte Aktion.');
  }

  return { join, names, leave, offlineSeat, lockedSeat, has: (id) => !!find(id), isBanned: (id) => g.banned.has(id), setOnline, hostAction, playerAction, tick, deadline, viewFor, _g: g, get seq() { return g.seq; } };
}
