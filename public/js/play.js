// Spieler-Handy: beitreten, Frage sehen, eigene Antwort tippen, abstimmen.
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
  let draft = '';
  let draftKey = '';
  let lastMyTurn = '';

  $('#tools').append(E.muteButton());
  const form = $('#joinForm');
  $('#code').value = room;
  $('#name').value = name;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    room = $('#code').value.toUpperCase().replace(/[^A-Z]/g, '');
    name = $('#name').value.trim();
    if (room.length !== 4 || !name) return;
    E.sound.unlock();
    start();
  });

  // Schon in diesem Raum gewesen (z. B. Seite neu geladen): direkt wieder verbinden
  if (room && name && E.store.get('room') === room) start();
  else form.hidden = false;

  function start() {
    form.hidden = true;
    $('#joinError').textContent = '';
    if (conn) conn.stop();
    conn = E.connect({
      hello: () => ({ op: 'join', room, key, name }),
      onStatus: (st) => { $('#conn').textContent = st === 'offline' ? 'Verbindung weg …' : ''; },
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
            form.hidden = false;
            view.replaceChildren();
            $('#me').hidden = true;
            $('#joinError').textContent = m.error;
            E.store.set('room', null);
          } else toast(m.error);
        }
      },
    });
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
      p.out && !p.spectator ? el('span.tag.danger', 'raus') : null].filter(Boolean));
  }

  function timerNode() {
    const n = el('div.timer');
    stopTimer = E.countdown(n, s.deadline, conn, (left) => { if (left > 0 && left <= 5 && s.phase === 'answer' && s.current.playerId === me) E.sound.play('tick'); });
    return n;
  }

  const head = (text, sub) => el('div.stage-head', sub ? el('span.kicker', sub) : null, el('h1', text));

  function lobby() {
    const p = mine();
    return el('div',
      head(p && p.spectator ? 'Das Spiel läuft schon' : 'Du bist drin!', 'Raum ' + room),
      el('p.hint', p && p.spectator ? 'Du schaust diese Runde zu und spielst beim nächsten Spiel mit.' : 'Warte, bis der Host startet.'),
      el('ul.chips', s.players.filter((x) => !x.spectator).map((x) => el('li' + (x.id === me ? '.me' : ''), x.name))));
  }

  function turn() {
    const mineNext = s.turnPlayer === me;
    return el('div',
      head(mineNext ? 'Gleich bist du dran!' : nameOf(s.turnPlayer) + ' ist dran', `Runde ${s.round}, Frage ${s.turnNo} von ${s.turnCount}`),
      el('p.hint', 'Der Host stellt gleich die Frage.'));
  }

  function answer() {
    const c = s.current;
    if (c.playerId !== me) {
      return el('div', head(nameOf(c.playerId) + ' antwortet …', `Runde ${s.round}`), el('p.question', c.question), timerNode());
    }
    const k = `${s.round}:${s.turnNo}`;
    if (k !== lastMyTurn) { lastMyTurn = k; E.sound.play('turn'); if (navigator.vibrate) navigator.vibrate(150); }
    if (draftKey !== k) { draftKey = k; draft = ''; }
    const input = el('input.answer-input', { maxlength: 140, autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'send', 'aria-label': 'Deine Antwort', placeholder: 'Deine Antwort' });
    input.value = draft;
    input.addEventListener('input', () => { draft = input.value; });
    const sendIt = (e) => {
      e.preventDefault();
      if (!input.value.trim()) { input.focus(); return; }
      conn.send({ op: 'answer', text: input.value });
    };
    setTimeout(() => input.focus(), 0);
    return el('div',
      head('Du bist dran!', `Runde ${s.round}`),
      el('p.question', c.question),
      timerNode(),
      el('form.answer-form', { onsubmit: sendIt }, input, el('button.primary.big', { type: 'submit' }, 'Antwort senden')));
  }

  function judge() {
    const c = s.current;
    return el('div',
      head(c.playerId === me ? 'Der Host bewertet deine Antwort …' : 'Der Host bewertet …', `Runde ${s.round}`),
      el('p.question.small', c.question),
      c.answer !== undefined ? E.slip(c.answer) : null);
  }

  function reveal() {
    const c = s.current;
    const who = c.playerId === me ? 'Deine Antwort' : 'Antwort von ' + nameOf(c.playerId);
    return el('div.reveal.' + (c.verdict || 'skip'),
      head(E.verdictText(c.verdict), who),
      el('p.question.small', c.question),
      c.answer !== undefined ? E.slip(c.answer, { verdict: c.verdict, mark: true }) : null);
  }

  function vote() {
    const p = mine();
    const canVote = p && !p.out && !p.spectator;
    const candidates = s.players.filter((x) => !x.out && !x.spectator && x.id !== me && (!s.runoff || s.runoff.includes(x.id)));
    const title = s.runoff ? 'Stichwahl!' : 'Wer hatte die dümmste Antwort?';
    if (!canVote) return el('div', head(title, 'Abstimmung'), el('p.hint', 'Du schaust zu.'), timerNode());
    const answersOf = (id) => s.history.filter((h) => h.playerId === id);
    return el('div',
      head(title, s.runoff ? 'Gleichstand: nur noch zwischen ' + s.runoff.map(nameOf).join(' und ') : 'Abstimmung'),
      timerNode(),
      el('ul.vote-list', candidates.map((x) => el('li',
        el('button.vote' + (s.myVote === x.id ? '.chosen' : ''), { type: 'button', 'aria-pressed': String(s.myVote === x.id), onclick: () => conn.send({ op: 'vote', target: x.id }) },
          el('span.who', x.name),
          el('span.slips', answersOf(x.id).map((h) => el('span.slip.mini.' + (h.verdict || 'skip') + (h.answer ? '' : '.none'),
            el('span.txt', h.answer !== undefined ? (h.answer || 'keine Antwort') : E.verdictText(h.verdict))))))))),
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
    return el('div.result', head(resultText(s.result), `Runde ${s.round}, Ergebnis`),
      el('ul.tally', s.result.tally.map(([id, n]) => el('li' + (s.result.losers.includes(id) ? '.loser' : ''), el('span.who', nameOf(id)), E.tally(n)))));
  }

  function over() {
    const text = s.winner === me ? 'Du gewinnst!' : s.winner ? nameOf(s.winner) + ' gewinnt!' : 'Keiner bleibt übrig';
    return el('div.over', head(text, 'Spielende'), s.result ? el('p.hint', resultText(s.result)) : null);
  }

  const VIEWS = { lobby, turn, answer, judge, reveal, vote, result, over };

  function render() {
    if (stopTimer) { stopTimer(); stopTimer = null; }
    renderMe();
    // Beim Tippen nicht neu zeichnen, wenn sich an der eigenen Frage nichts geändert hat
    const typing = document.activeElement && document.activeElement.classList.contains('answer-input');
    if (typing && s.phase === 'answer' && s.current.playerId === me && view.dataset.turn === `${s.round}:${s.turnNo}`) {
      view.querySelector('.timer') && (stopTimer = E.countdown(view.querySelector('.timer'), s.deadline, conn));
      return;
    }
    view.dataset.turn = `${s.round}:${s.turnNo}`;
    const nodes = [VIEWS[s.phase]()];
    if (!hostOnline) nodes.unshift(el('p.banner', 'Der Host ist gerade nicht verbunden.'));
    view.replaceChildren(...nodes);
  }
})();
