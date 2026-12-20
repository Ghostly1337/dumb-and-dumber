// Spieler-Handy: beitreten, Frage sehen, Antwort mündlich geben, abstimmen.
(function () {
  const { el, $ } = E;
  const view = $('#view');
  const params = new URLSearchParams(location.search);
  let room = (params.get('r') || E.store.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  let key = E.store.get('key');
  if (!key) { key = E.randomKey(32); E.store.set('key', key); }
  let name = E.store.get('name') || '';
  let conn = null;
  let s = null;
  let me = null;
  let stopTimer = null;
  let hostOnline = true;
  let lastMyTurn = '';

  $('#tools').append(E.muteButton());
  const form = $('#joinForm');
  $('#code').value = room;
  $('#name').value = name;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    room = codeValue();
    name = $('#name').value.trim();
    if (room.length !== 4 || !name) return;
    E.sound.unlock();
    start();
  });

  // ---------- Namensliste vom Host ----------
  // Hat der Host Namen vorgegeben, zeigt das Handy statt des Namensfelds Knöpfe zum Auswählen.
  // Vor dem Beitritt fragt es die Liste mit einer kurzen eigenen Verbindung ab ({ op: 'names' }).
  const codeValue = () => $('#code').value.toUpperCase().replace(/[^A-Z]/g, '');
  let pickFor = '';      // Raumcode, zu dem die angezeigte Liste gehört
  let peekTimer = null;

  function showPicker(list, code) {
    const on = Array.isArray(list) && list.length > 0;
    pickFor = on ? code : '';
    $('#nameRow').hidden = on;
    $('#name').required = !on;
    $('#joinBtn').hidden = on;
    $('#pickBox').hidden = !on;
    $('#pickList').replaceChildren(...(on ? list : []).map((x) => el('button.pick' + (x.free ? '' : '.taken'), {
      type: 'button',
      disabled: !x.free,
      onclick: () => {
        room = code;
        name = x.name;
        E.sound.unlock();
        start();
      },
    }, x.name, x.free ? null : el('span.pick-note', 'ist schon drin'))));
  }

  function peek(code) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(t); try { ws.close(); } catch (e) {} resolve(v); };
      const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/ws');
      const t = setTimeout(() => finish(null), 5000);
      ws.onopen = () => ws.send(JSON.stringify({ op: 'names', room: code }));
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === 'names') finish(m);
      };
      ws.onerror = () => finish(null);
      ws.onclose = () => finish(null);
    });
  }

  // Liste holen, solange das Beitrittsformular offen ist; alle paar Sekunden auffrischen,
  // damit gerade belegte Namen ausgegraut werden
  async function refreshPicker() {
    clearTimeout(peekTimer);
    const code = codeValue();
    if (form.hidden || code.length !== 4) { showPicker(null, ''); return; }
    const m = await peek(code);
    if (form.hidden || codeValue() !== code) return;
    if (m) showPicker(m.names, code);
    peekTimer = setTimeout(refreshPicker, 5000);
  }
  $('#code').addEventListener('input', () => { if (codeValue() !== pickFor) refreshPicker(); });

  // Schon in diesem Raum gewesen (z. B. Seite neu geladen): direkt wieder verbinden
  if (room && name && E.store.get('room') === room) start();
  else showForm();

  function showForm() {
    form.hidden = false;
    refreshPicker();
  }

  function start() {
    form.hidden = true;
    clearTimeout(peekTimer);
    $('#joinError').textContent = '';
    if (conn) conn.stop();
    conn = E.connect({
      hello: () => ({ op: 'join', room, key, name }),
      onStatus: (st) => {
        $('#conn').textContent = st === 'offline' ? 'Verbindung weg …' : '';
        E.replaced(st === 'replaced', () => conn);
      },
      onMessage(m) {
        if (m.t === 'hello') {
          me = m.id;
          E.store.set('room', room);
          E.store.set('name', name);
          history.replaceState(null, '', '/play.html?r=' + room);
        } else if (m.t === 'state') {
          s = m.s;
          E.soundFor(s);
          render();
        } else if (m.t === 'host') {
          hostOnline = m.online;
          if (s) render();
        } else if (m.t === 'error') {
          if (m.fatal) {
            backToForm(m.error, m.names);
            E.store.set('room', null);
          } else toast(m.error);
        } else if (m.t === 'left') {
          conn.stop();
          E.store.set('room', null);
          E.store.set('name', null);
          backToForm('', m.names);
        }
      },
    });
  }

  // Zurück zum Beitrittsformular (Fehler oder Name freigegeben), mit Namensliste, falls es eine gibt
  function backToForm(error, names) {
    form.hidden = false;
    view.replaceChildren();
    $('#me').hidden = true;
    $('#reacts').hidden = true;
    $('#others').hidden = true;
    $('#code').value = room;
    $('#joinError').textContent = error || '';
    if (names && names.length) showPicker(names, room);
    refreshPicker();
  }

  let toastTimer = null;
  function toast(text) {
    let t = $('#toast');
    if (!t) { t = el('div.toast', { id: 'toast', role: 'status' }); document.body.append(t); }
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  const nameOf = (id) => (id === me ? 'Du' : E.nameOf(s, id));
  const mine = () => s.players.find((p) => p.id === me);

  function renderMe() {
    const p = mine();
    const box = $('#me');
    box.hidden = !p;
    if (!p) return;
    box.replaceChildren(...[el('span.pname', p.name),
      p.spectator ? el('span.tag', 'schaut zu') : E.lives(p, s.settings.lives),
      !p.spectator && !p.out && s.phase !== 'lobby' && s.settings.mode !== 'typed' ? el('span.tag' + (p.joker ? '.joker-tag' : '.used'), { title: p.joker ? 'Joker „Frage tauschen“ noch frei' : 'Joker schon benutzt' }, p.joker ? 'Joker frei' : 'Joker weg') : null,
      p.out && !p.spectator ? el('span.tag.danger', 'raus') : null].filter(Boolean));
  }

  // Leben aller anderen Mitspieler (ab Spielstart), wer dran ist, ist gelb markiert
  function renderOthers() {
    const box = $('#others');
    const list = s.phase === 'lobby' ? [] : s.players.filter((x) => !x.spectator && x.id !== me);
    box.hidden = !list.length;
    if (!list.length) return box.replaceChildren();
    const turn = ['turn', 'answer', 'judge', 'reveal'].includes(s.phase) ? s.turnPlayer : null;
    box.replaceChildren(el('h2', 'Mitspieler'), el('ul.plist', list.map((x) => el('li.pl' + (x.out ? '.out' : '') + (x.id === turn ? '.active' : ''),
      el('span.pname', x.name), E.lives(x, s.settings.lives), x.out ? el('span.tag.danger', 'raus') : null))));
  }

  function timerNode() {
    const n = el('div.timer');
    stopTimer = E.countdown(n, s.deadline, conn, (left) => { if (left > 0 && left <= 5 && s.phase === 'answer' && (s.current.playerId === me || myTypedOpen())) E.sound.play('tick', left); });
    return n;
  }

  const head = (text, sub) => el('div.stage-head', sub ? el('span.kicker', sub) : null, el('h1', text));

  function lobby() {
    const p = mine();
    return el('div',
      head(p && p.spectator ? 'Das Spiel läuft schon' : 'Du bist drin!', 'Raum ' + room),
      el('p.hint', p && p.spectator ? 'Du schaust diese Runde zu und spielst beim nächsten Spiel mit.' : 'Warte, bis der Host startet.'),
      el('ul.chips', s.players.filter((x) => !x.spectator).map((x) => el('li' + (x.id === me ? '.me' : ''), x.name))),
      // Namensliste vom Host: Wer sich verwählt hat, gibt den Namen frei und wählt neu
      s.roster && p ? el('p.actions', el('button.ghost', { type: 'button', id: 'leaveBtn', onclick: () => conn.send({ op: 'leave' }) }, 'Falscher Name? Neu wählen')) : null);
  }

  // ---------- Modus „Alle tippen“ ----------
  const myTyped = () => (s.current && s.current.answers ? s.current.answers.find((x) => x.playerId === me) : null);
  // Ich antworte bei dieser Frage mit und habe noch nicht abgegeben
  const myTypedOpen = () => { const a = myTyped(); return !!a && a.text === null; };
  const doneText = (c) => `${c.answers.filter((x) => x.done).length} von ${c.answers.length} haben abgegeben`;
  let draftKey = '';
  let draftText = '';

  function typedAnswer() {
    const c = s.current;
    const a = myTyped();
    const k = `${s.round}:${s.turnNo}`;
    if (a && k !== lastMyTurn) { lastMyTurn = k; E.sound.play('turn'); if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(150); }
    if (draftKey !== k) { draftKey = k; draftText = ''; }
    let body;
    if (a && a.text === null) {
      const input = el('input.typed-input', { type: 'text', maxlength: 100, autocomplete: 'off', autocapitalize: 'sentences', spellcheck: 'false', enterkeyhint: 'send', placeholder: 'Deine Antwort', 'aria-label': 'Deine Antwort' });
      input.value = draftText;
      input.addEventListener('input', () => { draftText = input.value; });
      const sendIt = (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        conn.send({ op: 'answer', text });
      };
      body = [el('form.typed-form', { onsubmit: sendIt }, input, el('button.primary.big', { type: 'submit' }, 'Abschicken')),
        el('p.hint', 'Eine Antwort, danach ist sie fest.')];
      setTimeout(() => { if (input.isConnected && !draftText) input.focus(); }, 0);
    } else if (a) {
      body = [el('p.hint', 'Deine Antwort:'), E.slip(a.text), el('p.hint', 'Warte auf die anderen.')];
    } else {
      body = [el('p.hint', 'Alle Mitspieler tippen gerade ihre Antwort.')];
    }
    return el('div.typed',
      head(a ? 'Alle antworten!' : 'Alle tippen', `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`),
      el('p.question', c.question),
      timerNode(),
      ...body,
      el('p.hint.done-count', doneText(c)));
  }

  function typedJudge() {
    const c = s.current;
    const a = myTyped();
    return el('div.typed',
      head('Der Host bewertet', `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`),
      el('p.question.small', c.question),
      a ? el('p.hint', 'Deine Antwort:') : null,
      a ? E.slip(a.text, { emptyText: 'keine Antwort' }) : null,
      el('p.hint', 'Gleich siehst du alle Antworten.'));
  }

  function typedReveal() {
    const c = s.current;
    const a = myTyped();
    const right = c.answers.filter((x) => x.verdict === 'right').length;
    return el('div.reveal.typed',
      head(a ? (a.verdict === 'right' ? 'Richtig!' : 'Falsch') : `${right} von ${c.answers.length} richtig`, `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`),
      el('p.question.small', c.question),
      E.answerList(s, c.answers, { nameOf }));
  }

  function turn() {
    if (s.settings.mode === 'typed') {
      return el('div',
        head('Gleich kommt die nächste Frage', `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`),
        el('p.hint', 'Alle bekommen dieselbe Frage und tippen ihre Antwort ein.'));
    }
    const mineNext = s.turnPlayer === me;
    const sw = s.swapped;
    return el('div',
      head(mineNext ? 'Gleich bist du dran!' : nameOf(s.turnPlayer) + ' ist dran', `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`),
      sw ? el('p.joker-note', el('strong', 'Joker! '), (sw.playerId === me ? 'Du tauschst' : nameOf(sw.playerId) + ' tauscht') + ' die Frage.') : null,
      el('p.hint', sw ? 'Gleich kommt eine neue Frage, die Zeit läuft dann von vorn.' : 'Der Host stellt gleich die Frage.'));
  }

  // Antworten sind mündlich: Wer dran ist, sagt die Antwort laut, alle sehen Frage und Zeit.
  function answer() {
    if (s.current.answers) return s.phase === 'answer' ? typedAnswer() : typedJudge();
    const c = s.current;
    const mineNow = c.playerId === me;
    const k = `${s.round}:${s.turnNo}`;
    if (mineNow && k !== lastMyTurn) { lastMyTurn = k; E.sound.play('turn'); if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(150); }
    const p = mine();
    const canSwap = mineNow && !c.timeUp && p && p.joker;
    return el('div',
      head(mineNow ? 'Du bist dran!' : nameOf(c.playerId) + ' antwortet', `Runde ${s.round}`),
      el('p.question', c.question),
      c.timeUp ? el('p.timer.urgent.over', '0') : timerNode(),
      el('p.hint', mineNow ? (c.timeUp ? 'Zeit ist um. Der Host bewertet gleich.' : 'Sag deine Antwort laut.') : (c.timeUp ? 'Zeit ist um. Der Host bewertet gleich.' : 'Gut zuhören, gleich wird bewertet.')),
      canSwap ? jokerButton() : null);
  }

  // Joker „Frage tauschen“: einmal pro Spiel. Zweimal tippen, damit er nicht aus Versehen weg ist.
  let jokerArmed = false;
  function jokerButton() {
    const b = el('button.joker.big', { type: 'button' }, 'Joker: Frage tauschen');
    const hint = el('p.hint.joker-hint', 'Einmal pro Spiel: du bekommst eine neue Frage.');
    b.addEventListener('click', () => {
      if (!jokerArmed) {
        jokerArmed = true;
        b.textContent = 'Nochmal tippen zum Tauschen';
        b.classList.add('armed');
        setTimeout(() => { jokerArmed = false; if (b.isConnected) { b.textContent = 'Joker: Frage tauschen'; b.classList.remove('armed'); } }, 3000);
        return;
      }
      jokerArmed = false;
      conn.send({ op: 'swap' });
    });
    return el('div.joker-box', b, hint);
  }
  const judge = answer;

  function reveal() {
    if (s.current.answers) return typedReveal();
    const c = s.current;
    const who = c.playerId === me ? 'Du' : nameOf(c.playerId);
    return el('div.reveal.' + (c.verdict || 'skip'),
      head(E.verdictText(c.verdict), `Runde ${s.round}`),
      el('p.question.small', c.question),
      c.verdict ? E.slip(who, { verdict: c.verdict, mark: true }) : el('p.hint', who + ' wurde übersprungen.'));
  }

  function vote() {
    const p = mine();
    const canVote = p && !p.spectator;
    const candidates = s.players.filter((x) => !x.out && !x.spectator && x.id !== me && (!s.runoff || s.runoff.includes(x.id)));
    const title = s.runoff ? 'Stichwahl!' : 'Wer hatte die dümmste Antwort?';
    const sub = s.runoff ? 'Gleichstand: nur noch zwischen ' + s.runoff.map(nameOf).join(' und ') : 'Abstimmung';
    const questionsOf = (id) => s.history.filter((h) => h.playerId === id);
    // Zuschauer sehen dieselbe Liste, aber ohne Knöpfe; Ausgeschiedene stimmen weiter mit
    if (!canVote) {
      return el('div',
        head(title, sub),
        timerNode(),
        el('p.hint.watching', 'Du schaust zu und stimmst nicht mit ab.'),
        el('ul.vote-list', candidates.map((x) => el('li', el('div.vote.watch', el('span.who', x.name), E.qlog(questionsOf(x.id)))))),
        el('p.hint', `${s.voters} von ${s.voterCount} haben abgestimmt`));
    }
    return el('div',
      head(title, sub),
      timerNode(),
      el('ul.vote-list', candidates.map((x) => el('li',
        el('button.vote' + (s.myVote === x.id ? '.chosen' : ''), { type: 'button', 'aria-pressed': String(s.myVote === x.id), onclick: () => conn.send({ op: 'vote', target: x.id }) },
          el('span.who', x.name),
          E.qlog(questionsOf(x.id)))))),
      p.out ? el('p.hint', 'Du bist raus, stimmst aber weiter mit ab.') : null,
      el('p.hint', s.myVote ? 'Du kannst deine Stimme noch ändern.' : 'Tippe auf die Person mit der dümmsten Antwort.'),
      el('p.hint', `${s.voters} von ${s.voterCount} haben abgestimmt`));
  }

  function resultText(r) {
    if (!r.losers.length) return 'Niemand hat abgestimmt. Alle behalten ihre Leben.';
    const lost = r.losers.filter((id) => !r.eliminated.includes(id));
    const parts = [];
    if (lost.includes(me)) parts.push('Du verlierst ein Leben!');
    const others = lost.filter((id) => id !== me).map(nameOf);
    if (others.length) parts.push(`${others.join(' und ')} ${others.length > 1 ? 'verlieren' : 'verliert'} ein Leben.`);
    if (r.eliminated.includes(me)) parts.push('Du fliegst raus!');
    const out = r.eliminated.filter((id) => id !== me).map(nameOf);
    if (out.length) parts.push(`${out.join(' und ')} ${out.length > 1 ? 'fliegen' : 'fliegt'} raus!`);
    return parts.join(' ');
  }

  function result() {
    const age = E.since(E.resultKey(s));
    const lost = (id) => s.result.losers.includes(id);
    return el('div.result', head(resultText(s.result), `Runde ${s.round}, Ergebnis`),
      // eigenes Leben weg: großes Herz, das auf dem Handy zerbricht
      lost(me) ? el('div.bigheart', E.heartBreak('lostheart big', age)) : null,
      el('ul.tally', s.result.tally.map(([id, n]) => el('li' + (lost(id) ? '.loser' : ''),
        el('span.who', nameOf(id), lost(id) && id !== me ? E.heartBreak('lostheart', age) : null), E.tally(n)))));
  }

  function over() {
    const text = s.winner === me ? 'Du gewinnst!' : s.winner ? nameOf(s.winner) + ' gewinnt!' : 'Keiner bleibt übrig';
    return E.resume(el('div.over', head(text, 'Spielende'), s.result ? el('p.hint', resultText(s.result)) : null), E.since(E.resultKey(s)));
  }

  // Reaktionen: Wer zuschaut oder raus ist, schickt Emojis auf den Hauptbildschirm.
  // Die Leiste bleibt stehen (wird nicht bei jedem Zustand neu gebaut), damit Tippen nie ins Leere geht.
  const reacts = $('#reacts');
  let reactKey = '';
  let lastReact = 0;
  function renderReacts() {
    const p = mine();
    const on = !!p && s.settings.reactions && s.phase !== 'lobby' && (p.spectator || p.out);
    reacts.hidden = !on;
    document.body.classList.toggle('has-reacts', on);
    const key = (s.reactions || []).join('');
    if (!on || key === reactKey) return;
    reactKey = key;
    reacts.replaceChildren(el('span.reacts-label', 'Reagieren'), ...s.reactions.map((emoji) => {
      const b = el('button.react', { type: 'button', 'aria-label': 'Reaktion ' + emoji }, emoji);
      b.addEventListener('click', () => {
        const t = Date.now();
        if (t - lastReact < 350) return; // Doppeltippen abfangen, der Server bremst den Rest
        lastReact = t;
        if (!conn.send({ op: 'react', emoji })) return;
        b.classList.remove('sent'); void b.offsetWidth; b.classList.add('sent');
      });
      return b;
    }));
  }

  const VIEWS = { lobby, turn, answer, judge, reveal, vote, result, over };

  let lastPhase = '';
  function render() {
    const turnKey = `${s.round}:${s.turnNo}`;
    // Alle tippen: Während ich schreibe, kommen ständig Zustände (andere geben ab).
    // Dann nicht neu zeichnen (Tastatur und Text bleiben), nur den Zähler auffrischen.
    const input = view.querySelector('.typed-input');
    if (s.phase === 'answer' && s.current.answers && myTypedOpen() && input && view.dataset.turn === turnKey && view.dataset.phase === 'answer' && String(hostOnline) === view.dataset.host) {
      const n = view.querySelector('.done-count');
      if (n) n.textContent = doneText(s.current);
      renderMe();
      renderOthers();
      renderReacts();
      return;
    }
    if (stopTimer) { stopTimer(); stopTimer = null; }
    // Zeit abgelaufen, während ich dran war (oder noch tippte): Gong
    if (lastPhase === 'answer' && s.phase === 'judge' && view.dataset.turn === turnKey && (s.current.playerId === me || (myTyped() && !myTyped().text))) E.sound.play('timeup');
    lastPhase = s.phase;
    renderMe();
    renderOthers();
    renderReacts();
    view.dataset.turn = turnKey;
    view.dataset.phase = s.phase;
    view.dataset.host = hostOnline;
    const nodes = [VIEWS[s.phase]()];
    if (!hostOnline) nodes.unshift(el('p.banner', 'Der Host ist gerade nicht verbunden.'));
    view.replaceChildren(...nodes);
  }
})();
