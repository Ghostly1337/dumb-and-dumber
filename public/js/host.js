// Host-Pult: Raum öffnen, Fragen stellen, Antworten bewerten, Abstimmung steuern.
// Der Server führt das Spiel; diese Seite zeigt nur die Host-Sicht und schickt Aktionen.
(function () {
  const { el, $ } = E;
  const stage = $('#stage');
  const plist = $('#players');
  let s = null;          // letzter Zustand vom Server
  let room = E.store.get('hostRoom');
  let token = E.store.get('hostToken');
  if (!token) { token = E.randomKey(32); E.store.set('hostToken', token); }
  let stopTimer = null;
  let pool = E.questions.load();
  let pick = -1;         // Index der angezeigten Pool-Frage
  let draft = null;      // Text im Fragenfeld (bleibt beim Neuzeichnen erhalten)
  let lastTurnKey = '';
  let rosterSynced = ''; // Raum, für den die gespeicherte Namensliste schon geprüft wurde

  // Reaktionen der Zuschauer an/aus (jederzeit, auch mitten im Spiel)
  const reactBtn = el('button.ghost.react-toggle', { type: 'button', id: 'reactToggle', 'aria-pressed': 'true', title: 'Emojis von Zuschauern und Ausgeschiedenen auf diesem Bildschirm' }, 'Reaktionen an');
  reactBtn.addEventListener('click', () => { if (s) act('reactions', { on: !s.settings.reactions }); });
  // Neuer Raumcode: jederzeit oben, auch mitten im Spiel (das Spiel endet dann)
  const newRoomBtn = el('button.ghost', { type: 'button', id: 'newRoomBtn', title: 'Frischer Code, alle treten neu bei. Sperren aus dem alten Raum gelten nicht mehr.' }, 'Neuer Raumcode');
  newRoomBtn.addEventListener('click', () => { if (s && confirmNewRoom()) act('newRoom'); });
  $('#tools').append(newRoomBtn, reactBtn, E.muteButton());

  const conn = E.connect({
    hello: () => ({ op: 'host', room, token }),
    onStatus: (st) => {
      $('#conn').textContent = st === 'offline' ? 'Verbindung weg, verbinde neu …' : st === 'stopped' ? 'Verbindung beendet, bitte neu laden' : '';
      E.replaced(st === 'replaced', () => conn);
    },
    onMessage(m) {
      if (m.t === 'hello') {
        room = m.room;
        E.store.set('hostRoom', room);
        $('#room').textContent = 'Raum ' + room;
      } else if (m.t === 'state') {
        s = m.s;
        restoreRoster();
        E.soundFor(s);
        render();
      } else if (m.t === 'react') {
        if (s && s.settings.reactions) E.reactFly(m.emoji, m.name);
      } else if (m.t === 'error') {
        toast(m.error);
      }
    },
  });
  const act = (op, extra = {}) => conn.send({ op, ...extra });

  let toastTimer = null;
  function toast(text) {
    let t = $('#toast');
    if (!t) { t = el('div.toast', { id: 'toast', role: 'status' }); document.body.append(t); }
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  // ---------- Fragenpool ----------
  // Liste zum Durchsuchen (offen/gestellt abhaken, im Zug gezielt eine Frage nehmen),
  // das Textfeld nur noch zum Eintippen/Bearbeiten der ganzen Liste.
  const qtext = $('#qtext');
  const qlist = $('#qlist');
  const SHOW_MAX = 200;
  let filter = 'open';
  let query = '';
  function poolInfo() {
    const open = pool.filter((x) => !x.used).length;
    $('#qinfo').textContent = pool.length ? `${pool.length} Fragen, ${open} offen` : 'noch leer';
    renderPool();
  }
  function setEditor(on) {
    $('#qedit').hidden = !on;
    $('#qbrowse').hidden = on || !pool.length;
    const t = $('#qeditToggle');
    t.hidden = on;
    t.textContent = pool.length ? 'Bearbeiten' : 'Eintippen';
    t.setAttribute('aria-expanded', String(on));
    if (on) qtext.value = E.questions.toText(pool);
  }
  function setPool(list) {
    // Notizen und „gestellt“-Markierung bleiben erhalten, wenn dieselbe Frage wieder auftaucht
    const old = new Map(pool.map((x) => [x.q, x]));
    pool = list.map((x) => ({ ...x, note: x.note || (old.get(x.q) || {}).note || '', used: x.used || !!(old.get(x.q) || {}).used }));
    E.questions.save(pool);
    pick = -1;
    draft = null;
    setEditor(!pool.length);
    poolInfo();
    render();
  }
  function setUsed(x, used) { x.used = used; E.questions.save(pool); poolInfo(); }
  // im Zug: diese Frage statt der zufälligen nehmen
  function take(i) {
    pick = i;
    draft = pool[i].q;
    render();
    const ta = $('.qinput');
    if (ta) ta.focus();
  }
  function renderPool() {
    if (!pool.length) { qlist.replaceChildren(); return; }
    const q = query.trim().toLowerCase();
    const turn = !!s && s.phase === 'turn';
    const rows = [];
    let found = 0;
    pool.forEach((x, i) => {
      if ((filter === 'open' && x.used) || (filter === 'used' && !x.used)) return;
      if (q && !x.q.toLowerCase().includes(q) && !x.a.toLowerCase().includes(q)) return;
      if (found++ >= SHOW_MAX) return;
      const text = [el('span.qq', x.q), x.a ? el('span.qa', x.a) : null];
      rows.push(el('li.qitem' + (x.used ? '.used' : '') + (turn && i === pick && draft === x.q ? '.current' : ''),
        el('input', { type: 'checkbox', checked: x.used, 'aria-label': 'Schon gestellt: ' + x.q, onchange: (e) => setUsed(x, e.target.checked) }),
        turn ? el('button.qtake', { type: 'button', onclick: () => take(i), title: 'Diese Frage nehmen' }, text) : el('div.qtake', text)));
    });
    if (found > SHOW_MAX) rows.push(el('li.qmore.hint', `${found - SHOW_MAX} weitere, Suche eingrenzen.`));
    if (!found) rows.push(el('li.qmore.hint', q ? 'Keine Frage passt zur Suche.' : filter === 'used' ? 'Noch keine Frage gestellt.' : 'Alle Fragen sind gestellt.'));
    qlist.replaceChildren(...rows);
  }

  $('#qeditToggle').addEventListener('click', () => { setEditor(true); qtext.focus(); });
  $('#qcancel').addEventListener('click', () => setEditor(false));
  $('#qsave').addEventListener('click', () => { setPool(E.questions.parse(qtext.value)); toast(`${pool.length} Fragen übernommen.`); });
  $('#qfile').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    if (f.size > 2_000_000) return toast('Die Datei ist zu groß (max. 2 MB).');
    const list = E.questions.parse(await f.text());
    if (!list.length) return toast('In der Datei wurden keine Fragen gefunden.');
    setPool(list);
    toast(`${list.length} Fragen geladen.`);
  });
  $('#qsearch').addEventListener('input', (e) => { query = e.target.value; renderPool(); });
  document.querySelectorAll('.seg [data-filter]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.filter;
    document.querySelectorAll('.seg [data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderPool();
  }));
  $('#qreset').addEventListener('click', () => { pool.forEach((x) => { x.used = false; }); E.questions.save(pool); poolInfo(); });
  setEditor(!pool.length);
  poolInfo();
  // Fragen-Editor in einem anderen Tab hat die Liste geändert: übernehmen, gewählte Frage behalten
  window.addEventListener('storage', (e) => {
    if (e.key !== 'dd.pool') return;
    pool = E.questions.load();
    if (pick >= 0) pick = pool.findIndex((x) => x.q === draft);
    if (!$('#qedit').hidden) return poolInfo();
    setEditor(!pool.length);
    poolInfo();
  });

  function nextPick() {
    pick = E.questions.pickRandom(pool, pick);
    draft = pick >= 0 ? pool[pick].q : '';
  }

  // ---------- Zeichnen ----------
  const name = (id) => E.nameOf(s, id);
  const btn = (text, onclick, cls = '', extra = {}) => el('button' + (cls ? '.' + cls : ''), { type: 'button', onclick, ...extra }, text);

  function renderPlayers() {
    plist.replaceChildren();
    if (!s.players.length) plist.append(el('li.hint', 'Noch niemand da.'));
    s.players.forEach((p) => {
      const li = el('li.pl' + (p.out ? '.out' : '') + (p.online ? '' : '.offline') + (p.id === s.turnPlayer ? '.active' : ''),
        el('span.dot', { title: p.online ? 'verbunden' : 'getrennt' }),
        // Name oben, darunter Herzen und Kreise: so bleibt der Name lesbar
        el('span.pinfo',
          el('span.pname', p.name),
          el('span.pmeta',
            p.spectator ? el('span.tag', 'schaut zu') : E.lives(p, s.settings.lives),
            s.phase !== 'lobby' && !p.spectator ? E.rounds(s.history.filter((h) => h.playerId === p.id), p.out ? 0 : s.settings.perPlayer) : null)),
        el('span.pact',
          s.phase !== 'lobby' && !p.spectator ? btn('−', () => act('lives', { id: p.id, delta: -1 }), 'mini', { 'aria-label': `${p.name}: Leben abziehen` }) : null,
          s.phase !== 'lobby' && !p.spectator ? btn('+', () => act('lives', { id: p.id, delta: 1 }), 'mini', { 'aria-label': `${p.name}: Leben dazu` }) : null,
          // Offline im laufenden Spiel: Platz für ein neues Handy freigeben (sonst ist er geschützt)
          s.phase !== 'lobby' && !p.online && !p.freed ? btn('frei', () => act('free', { id: p.id }), 'mini', { 'aria-label': `Platz von ${p.name} für ein neues Gerät freigeben`, title: 'Neues Gerät darf diesen Platz übernehmen' }) : null,
          s.phase !== 'lobby' && !p.online && p.freed ? el('span.tag', 'frei') : null,
          !p.out ? btn('×', () => { if (confirmKick(p)) act('kick', { id: p.id }); }, 'mini.danger', { 'aria-label': `${p.name} entfernen` }) : null));
      plist.append(li);
    });
  }
  // Zweimal klicken statt Dialog (Browser-Dialoge blockieren die Seite)
  let kickArmed = null;
  function confirmKick(p) {
    if (kickArmed === p.id) { kickArmed = null; return true; }
    kickArmed = p.id;
    toast(`Nochmal × klicken, um ${p.name} zu entfernen.`);
    setTimeout(() => { if (kickArmed === p.id) kickArmed = null; }, 4000);
    return false;
  }

  function header(text, sub) {
    return el('div.stage-head', el('span.kicker', sub || ''), el('h1', text));
  }

  // Der Host-Bildschirm (oft der Fernseher) tickt in den letzten 5 Sekunden für alle hörbar
  function timerNode() {
    const n = el('div.timer', { 'aria-label': 'Restzeit in Sekunden' });
    stopTimer = E.countdown(n, s.deadline, conn, (left) => { if (left > 0 && left <= 5) E.sound.play('tick', left); });
    return n;
  }

  function solution() {
    if (pick < 0 || !pool[pick] || draft !== pool[pick].q) return null;
    const x = pool[pick];
    if (!x.a && !x.note) return null;
    return solutionNode(x);
  }
  function solutionNode(x) {
    const note = noteExtra(x);
    return el('p.solution', x.a ? el('strong', 'Lösung: ', x.a) : null, note ? el('span', note) : null);
  }
  // Notizen aus den Fragensets beginnen oft selbst mit „Lösung: …“: das nicht doppelt zeigen
  function noteExtra(x) {
    let n = (x.note || '').trim();
    const m = n.match(/^Lösung:\s*/i);
    if (m) {
      const rest = n.slice(m[0].length);
      const cut = rest.indexOf(' · ');
      n = cut >= 0 ? rest.slice(cut + 3).trim() : (x.a && rest.trim().toLowerCase() !== x.a.trim().toLowerCase() ? rest.trim() : '');
    }
    return n;
  }
  // Lösung zur gestellten Frage (für die Bewertung)
  function solutionFor(question) {
    const x = pool.find((q) => q.q === question);
    if (!x || (!x.a && !x.note)) return null;
    return solutionNode(x);
  }

  function lobby() {
    const link = location.origin + '/play.html?r=' + room;
    const qr = el('div.qr');
    try { qr.append(qrNode(link)); } catch (e) { /* ohne QR geht es auch */ }
    const st = s.settings;
    const num = (key, label, [lo, hi]) => el('label', label,
      el('input', { type: 'number', min: lo, max: hi, value: st[key], 'data-key': key, inputmode: 'numeric' }));
    const typedMode = st.mode === 'typed';
    const mode = el('select', { 'data-key': 'mode' },
      el('option', { value: 'oral', selected: !typedMode }, 'Reihum, Antwort laut sagen'),
      el('option', { value: 'typed', selected: typedMode }, 'Alle gleichzeitig, Antwort tippen'));
    const form = el('form.settings', { onchange: saveSettings, onsubmit: (e) => e.preventDefault() },
      el('label.check', 'Spielmodus', mode,
        el('span.hint', typedMode
          ? 'Alle bekommen dieselbe Frage und tippen ihre Antwort aufs Handy. Du bewertest danach jede Antwort.'
          : 'Einer nach dem anderen (A B C A B C), die Antwort wird laut gesagt.')),
      num('lives', 'Leben', [1, 9]),
      num('perPlayer', typedMode ? 'Fragen pro Runde' : 'Fragen pro Spieler und Runde', [1, 5]),
      num('answerSec', 'Zeit zum Antworten (Sek.)', [5, 120]),
      num('voteSec', 'Zeit zum Abstimmen (Sek.)', [10, 180]));
    const n = s.players.filter((p) => !p.spectator).length;
    return el('div.lobby',
      header('Kommt rein', n ? `${n} ${n === 1 ? 'Spieler ist' : 'Spieler sind'} da` : 'Noch niemand da'),
      el('div.join-box', qr, el('div',
        el('p.hint', 'Raumcode'),
        el('p.bigcode', { 'aria-label': 'Raumcode ' + room.split('').join(' ') }, room.split('').map((c) => el('span', c))),
        el('p', 'QR-Code scannen oder ', el('span.big-link', location.host), ' öffnen und den Code eintippen.'))),
      el('div.actions', btn(n < 2 ? 'Warte auf mindestens 2 Spieler' : `Spiel starten (${n} Spieler)`, () => act('start'), 'primary.big', { disabled: n < 2 })),
      form, rosterForm());
  }

  // Namensliste: ein Name pro Zeile. Bleibt im Browser gespeichert, damit sie nach einem
  // Server-Neustart (neuer Raum) nicht neu getippt werden muss.
  let rosterFocus = false;
  function rosterForm() {
    const list = s.roster || [];
    const joined = (n) => s.players.some((p) => p.name.toLowerCase() === n.toLowerCase());
    const missing = list.filter((x) => !joined(x.name)).map((x) => x.name);
    const input = el('input', { id: 'rosterInput', maxlength: 20, placeholder: 'Name', autocomplete: 'off', 'aria-label': 'Spielername hinzufügen', 'aria-describedby': 'rosterHint' });
    const add = () => {
      const name = input.value.trim();
      if (!name) return;
      input.value = '';
      rosterFocus = true;
      saveRoster([...(s.roster || []).map((x) => x.name), name]);
    };
    if (rosterFocus) { rosterFocus = false; setTimeout(() => input.focus(), 0); }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    return el('form.settings.roster', { onsubmit: (e) => { e.preventDefault(); add(); } },
      el('p.roster-title', 'Spielernamen vorgeben'),
      list.length ? el('ul.roster-list', list.map((x) => el('li' + (joined(x.name) ? '.here' : ''),
        el('span', x.name),
        el('button.roster-del', { type: 'button', 'aria-label': x.name + ' entfernen', onclick: () => saveRoster((s.roster || []).map((y) => y.name).filter((n) => n !== x.name)) }, '×')))) : null,
      el('div.roster-add', input, el('button.primary', { type: 'submit' }, 'Hinzufügen')),
      el('span.hint', { id: 'rosterHint' }, list.length
        ? 'Die Spieler tippen am Handy auf ihren Namen, statt ihn einzugeben.'
        : 'Leer lassen: Jeder tippt seinen Namen selbst ein.'),
      list.length ? el('p.hint.roster-status', { id: 'rosterStatus' }, missing.length
        ? `${list.length - missing.length} von ${list.length} da. Fehlen noch: ${missing.join(', ')}`
        : `Alle ${list.length} sind da.`) : null);
  }

  function saveRoster(names) {
    names = names.map((x) => x.trim()).filter(Boolean);
    E.store.set('hostRoster', JSON.stringify(names));
    act('roster', { names });
  }

  // Neuer Raum (z. B. nach einem Neustart) mit leerer Liste: gespeicherte Liste einmal mitschicken
  function restoreRoster() {
    if (rosterSynced === room) return;
    rosterSynced = room;
    let saved = [];
    try { saved = JSON.parse(E.store.get('hostRoster') || '[]'); } catch (e) {}
    if (Array.isArray(saved) && saved.length && !(s.roster || []).length) act('roster', { names: saved });
  }

  function saveSettings(ev) {
    const f = ev.currentTarget;
    const settings = {};
    f.querySelectorAll('input, select').forEach((i) => {
      settings[i.dataset.key] = i.type === 'checkbox' ? i.checked : i.tagName === 'SELECT' ? i.value : Number(i.value);
    });
    act('settings', { settings });
  }

  function qrNode(text) {
    const m = JQR.matrix(text);
    const size = m.length + JQR.QUIET * 2;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR-Code zum Beitreten');
    const bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('width', size); bg.setAttribute('height', size); bg.setAttribute('fill', '#fff');
    let d = '';
    m.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c + JQR.QUIET} ${r + JQR.QUIET}h1v1h-1z`; }));
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d); path.setAttribute('fill', '#000');
    svg.append(bg, path);
    return svg;
  }

  function roundInfo() { return `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`; }

  function turn() {
    // Nach dem Joker gibt es sofort eine neue Zufallsfrage (die getauschte ist schon als gestellt markiert)
    const key = `${s.round}:${s.turnNo}:${s.swapped ? s.swapped.n : 0}`;
    if (key !== lastTurnKey) { lastTurnKey = key; nextPick(); }
    const ta = el('textarea.qinput', { rows: 3, maxlength: 300, placeholder: 'Frage eintippen oder aus dem Pool nehmen', 'aria-label': 'Frage' });
    ta.value = draft || '';
    ta.addEventListener('input', () => { draft = ta.value; });
    const ask = () => {
      const q = ta.value.trim();
      if (!q) { toast('Bitte erst eine Frage eintragen.'); ta.focus(); return; }
      if (pick >= 0 && pool[pick] && pool[pick].q === q) { pool[pick].used = true; E.questions.save(pool); poolInfo(); }
      act('ask', { question: q });
    };
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
    setTimeout(() => ta.focus(), 0);
    const typedMode = s.settings.mode === 'typed';
    return el('div',
      header(typedMode ? 'Frage für alle' : name(s.turnPlayer) + ' ist dran', roundInfo()),
      s.swapped ? el('p.joker-note', el('strong', 'Joker: '), name(s.swapped.playerId) + ' tauscht die Frage. Stell eine neue, die Zeit läuft dann von vorn.') : null,
      ta, solution(),
      pool.length && pick < 0 ? el('p.hint', 'Alle Fragen aus der Liste sind schon gestellt. Tipp eine ein oder setz sie in der Fragenliste wieder auf offen.') : null,
      pool.length ? el('p.hint', 'Lieber eine bestimmte Frage? Tipp sie in der Fragenliste an.') : null,
      el('div.actions',
        btn('Frage stellen', ask, 'primary.big'),
        pool.length ? btn('Andere Frage', () => { nextPick(); render(); }) : null,
        typedMode ? null : btn('Spieler überspringen', () => act('next'), 'ghost')));
  }

  // Der Spieler antwortet mündlich. Der Host hört zu, sieht die Lösung und bewertet sofort
  // (auch noch nach Ablauf der Zeit).
  function answer() {
    if (s.current.answers) return s.phase === 'answer' ? typedAnswer() : typedJudge();
    const c = s.current;
    const p = s.players.find((x) => x.id === c.playerId);
    return el('div',
      header(name(c.playerId) + (c.timeUp ? ': Zeit ist um' : ' antwortet'), roundInfo()),
      el('p.question', c.question),
      c.timeUp ? el('p.timer.urgent.over', '0') : timerNode(),
      solutionFor(c.question),
      el('div.actions.judge',
        btn(['Richtig ', el('kbd', 'R')], () => act('judge', { ok: true }), 'right.big', { 'aria-keyshortcuts': 'R' }),
        btn(['Falsch ', el('kbd', 'F')], () => act('judge', { ok: false }), 'wrong.big', { 'aria-keyshortcuts': 'F' }),
        p && p.joker ? btn('Joker: Frage tauschen', () => act('swap'), 'joker', { title: name(c.playerId) + ' hat den Joker noch' }) : null,
        btn('Überspringen', () => act('next'), 'ghost')),
      p && !p.joker ? el('p.hint', name(c.playerId) + ' hat den Joker schon benutzt.') : null);
  }
  const judge = answer;

  // ---------- Modus „Alle tippen“ ----------
  // Während die Zeit läuft: wer hat schon abgegeben (Texte erst danach, auch für den Host)
  function typedAnswer() {
    const c = s.current;
    const done = c.answers.filter((x) => x.done).length;
    return el('div',
      header('Alle tippen', roundInfo()),
      el('p.question', c.question),
      timerNode(),
      solutionFor(c.question),
      el('div.vote-progress', el('strong', `${done} von ${c.answers.length}`), ' haben abgegeben'),
      el('ul.chips.done-list', c.answers.map((x) => el('li' + (x.done ? '.done' : ''), name(x.playerId), x.done ? ' ✓' : ''))),
      el('div.actions', btn('Zeit beenden, Antworten zeigen', () => act('endAnswers'), 'primary')));
  }

  // Jede Antwort richtig/falsch markieren, dann für alle auflösen
  function typedJudge() {
    const c = s.current;
    const x0 = pool.find((q) => q.q === c.question);
    const sol = x0 && x0.a;
    const open = c.answers.filter((x) => !x.verdict).length;
    const hits = sol ? c.answers.filter((x) => !x.verdict && E.sameAnswer(x.text, sol)) : [];
    const markBtns = (x) => el('span.mark-btns',
      sol && x.text && E.sameAnswer(x.text, sol) ? el('span.tag.match', 'wie Lösung') : null,
      btn('Richtig', () => act('mark', { id: x.playerId, ok: true }), 'right' + (x.verdict === 'right' ? '.on' : ''), { 'aria-pressed': String(x.verdict === 'right'), 'aria-label': name(x.playerId) + ': richtig' }),
      btn('Falsch', () => act('mark', { id: x.playerId, ok: false }), 'wrong' + (x.verdict === 'wrong' ? '.on' : ''), { 'aria-pressed': String(x.verdict === 'wrong'), 'aria-label': name(x.playerId) + ': falsch' }));
    return el('div.typed-judge',
      header('Antworten bewerten', roundInfo()),
      el('p.question.small', c.question),
      solutionFor(c.question),
      E.answerList(s, c.answers, { mark: false, extra: markBtns }),
      el('div.actions',
        btn(open ? `Noch ${open} zu bewerten` : ['Auflösen ', el('kbd', 'Leertaste')], () => act('reveal'), 'primary.big', { disabled: open > 0, 'aria-keyshortcuts': 'Space' }),
        hits.length ? btn(`${hits.length} wie Lösung: richtig`, () => act('mark', { ids: hits.map((x) => x.playerId), ok: true })) : null,
        open ? btn('Rest falsch', () => act('mark', { ids: c.answers.filter((x) => !x.verdict).map((x) => x.playerId), ok: false }), 'ghost') : null));
  }

  function typedReveal() {
    const c = s.current;
    const right = c.answers.filter((x) => x.verdict === 'right').length;
    return el('div.reveal',
      header(`${right} von ${c.answers.length} richtig`, roundInfo()),
      el('p.question.small', c.question),
      solutionFor(c.question),
      E.answerList(s, c.answers),
      el('div.actions', btn([s.turnNo >= s.turnCount ? 'Zur Abstimmung ' : 'Nächste Frage ', el('kbd', 'Leertaste')], () => act('next'), 'primary.big', { 'aria-keyshortcuts': 'Space' })));
  }

  function reveal() {
    if (s.current.answers) return typedReveal();
    const c = s.current;
    return el('div.reveal.' + (c.verdict || 'skip'),
      header(E.verdictText(c.verdict), roundInfo()),
      el('p.question.small', c.question),
      c.verdict ? E.slip(name(c.playerId), { verdict: c.verdict, mark: true }) : null,
      el('div.actions', btn([s.turnNo >= s.turnCount ? 'Zur Abstimmung ' : 'Nächste Frage ', el('kbd', 'Leertaste')], () => act('next'), 'primary.big', { 'aria-keyshortcuts': 'Space' })));
  }

  // Alle Lebenden (in der Stichwahl nur die Gleichplatzierten) mit ihren Fragen der Runde (✓/✗).
  // Der Host stimmt mit: ein Klick auf eine Person ist seine Stimme, sie lässt sich noch ändern.
  function voteList() {
    const ids = s.players.filter((p) => !p.out && !p.spectator && (!s.runoff || s.runoff.includes(p.id))).map((p) => p.id);
    return el('ul.vote-list.host-votes', ids.map((id) => el('li',
      el('button.vote' + (s.myVote === id ? '.chosen' : ''), { type: 'button', 'aria-pressed': String(s.myVote === id), onclick: () => act('vote', { target: id }) },
        el('span.who', name(id)),
        E.qlog(s.history.filter((h) => h.playerId === id))))));
  }

  function vote() {
    const title = s.runoff ? 'Stichwahl: ' + s.runoff.map(name).join(' oder ') : 'Wer hatte die dümmste Antwort?';
    return el('div',
      header(title, `Runde ${s.round}, Abstimmung`),
      el('div.vote-progress', el('strong', `${s.voters} von ${s.voterCount}`), ' haben abgestimmt (du zählst mit)'),
      timerNode(),
      s.firstTally ? el('p.hint', 'Erste Abstimmung: ', tallyText(s.firstTally)) : null,
      el('p.hint', s.myVote ? 'Deine Stimme ist abgegeben, du kannst sie noch ändern.' : 'Du stimmst mit: klick auf die Person mit der dümmsten Antwort.'),
      voteList(),
      el('div.actions', btn('Abstimmung jetzt beenden', () => act('closeVote'))));
  }

  const tallyText = (t) => t.map(([id, n]) => `${name(id)} ${n}`).join(', ');

  function tallyBars(tally, breaking = false) {
    const age = E.since(E.resultKey(s));
    return el('ul.tally', tally.map(([id, n]) => {
      const lost = s.result.losers.includes(id);
      return el('li' + (lost ? '.loser' : ''),
        el('span.who', name(id), lost && breaking ? E.heartBreak('lostheart', age) : null), E.tally(n));
    }));
  }

  function resultText(r) {
    if (!r.losers.length) return 'Niemand hat abgestimmt. Alle behalten ihre Leben.';
    const lost = r.losers.filter((id) => !r.eliminated.includes(id)).map(name);
    const parts = [];
    if (lost.length) parts.push(`${lost.join(' und ')} ${lost.length > 1 ? 'verlieren' : 'verliert'} ein Leben.`);
    if (r.eliminated.length) parts.push(`${r.eliminated.map(name).join(' und ')} ${r.eliminated.length > 1 ? 'fliegen' : 'fliegt'} raus!`);
    return parts.join(' ');
  }

  function result() {
    const r = s.result;
    return el('div.result',
      header(resultText(r), `Runde ${s.round}, Ergebnis${r.runoff ? ' nach Stichwahl' : ''}`),
      tallyBars(r.tally, true),
      el('div.actions', btn(['Nächste Runde ', el('kbd', 'Leertaste')], () => act('nextRound'), 'primary.big', { 'aria-keyshortcuts': 'Space' })));
  }

  function over() {
    const r = s.result;
    return E.resume(el('div.over',
      header(s.winner ? name(s.winner) + ' gewinnt!' : 'Keiner bleibt übrig', 'Spielende'),
      r ? el('p.hint', resultText(r)) : null,
      r && r.tally.length ? tallyBars(r.tally) : null,
      el('div.actions', btn('Neues Spiel mit denselben Leuten', () => act('reset'), 'primary.big'))), E.since(E.resultKey(s)));
  }

  const VIEWS = { lobby, turn, answer, judge, reveal, vote, result, over };

  function render() {
    if (!s) return;
    if (stopTimer) { stopTimer(); stopTimer = null; }
    const focusedQ = document.activeElement && document.activeElement.classList.contains('qinput');
    if (s.phase === 'lobby' && document.activeElement && document.activeElement.closest && document.activeElement.closest('.settings:not(.roster)')) {
      renderPlayers(); // Eingabe in den Einstellungen nicht unterbrechen
      return;
    }
    if (s.phase === 'turn' && focusedQ && stage.dataset.phase === 'turn' && stage.dataset.turn === `${s.round}:${s.turnNo}:${s.swapped ? s.swapped.n : 0}`) {
      renderPlayers();
      return;
    }
    const turnKey = `${s.round}:${s.turnNo}:${s.swapped ? s.swapped.n : 0}`;
    // Zeit abgelaufen, bevor bewertet wurde: Gong (einmal pro Frage)
    if (stage.dataset.phase === 'answer' && s.phase === 'judge' && stage.dataset.turn === turnKey
      && !(s.current.answers && s.current.answers.every((x) => x.done))) E.sound.play('timeup');
    stage.dataset.phase = s.phase;
    stage.dataset.turn = turnKey;
    stage.replaceChildren(VIEWS[s.phase]());
    renderPlayers();
    renderPool();
    reactBtn.textContent = s.settings.reactions ? 'Reaktionen an' : 'Reaktionen aus';
    reactBtn.setAttribute('aria-pressed', String(!!s.settings.reactions));
    const tools = $('#tools');
    if (s.phase !== 'lobby' && !$('#resetBtn')) {
      tools.prepend(btn('Spiel beenden', () => { if (confirmReset()) act('reset'); }, 'ghost', { id: 'resetBtn' }));
    } else if (s.phase === 'lobby' && $('#resetBtn')) $('#resetBtn').remove();
  }
  // Neuer Code: wer schon drin ist, fliegt raus. Dann zweimal klicken.
  let newRoomArmed = false;
  function confirmNewRoom() {
    const n = s.players.length;
    if (!n || newRoomArmed) { newRoomArmed = false; return true; }
    newRoomArmed = true;
    toast((s.phase === 'lobby' ? 'Nochmal klicken: ' : 'Nochmal klicken: Das Spiel endet, ')
      + (n === 1 ? 'der Spieler muss' : `alle ${n} müssen`) + ' mit dem neuen Code neu beitreten.');
    setTimeout(() => { newRoomArmed = false; }, 4000);
    return false;
  }
  let resetArmed = false;
  function confirmReset() {
    if (resetArmed) { resetArmed = false; return true; }
    resetArmed = true;
    toast('Nochmal klicken, um das Spiel zu beenden (alle zurück in die Lobby).');
    setTimeout(() => { resetArmed = false; }, 4000);
    return false;
  }

  // Tastatur: R/F bewerten, Leertaste weiter
  document.addEventListener('keydown', (e) => {
    if (!s || e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const typedMode = s.settings.mode === 'typed';
    const judging = !typedMode && (s.phase === 'answer' || s.phase === 'judge');
    if (judging && k === 'r') act('judge', { ok: true });
    else if (judging && k === 'f') act('judge', { ok: false });
    else if (k === ' ' && s.phase === 'reveal') { e.preventDefault(); act('next'); }
    else if (k === ' ' && typedMode && s.phase === 'judge' && s.current.answers.every((x) => x.verdict)) { e.preventDefault(); act('reveal'); }
    else if (k === ' ' && s.phase === 'result') { e.preventDefault(); act('nextRound'); }
  });
})();
