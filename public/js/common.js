// Gemeinsame Bausteine für Host und Spieler: DOM-Helfer, Verbindung, Sounds, Leben-Anzeige.
// Alles aus Namen, Fragen und Antworten kommt nur per textContent ins DOM (nie als HTML).
(function () {
  const E = (window.E = {});

  /** Element bauen: el('div.card', { onclick }, 'Text', kind) */
  E.el = function el(sel, attrs, ...kids) {
    const [tag, ...cls] = sel.split('.');
    const n = document.createElement(tag || 'div');
    if (cls.length) n.className = cls.join(' ');
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else if (k === 'text') n.textContent = v;
        else if (k === 'dataset') Object.assign(n.dataset, v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    kids.flat(Infinity).forEach((k) => { if (k != null && k !== false) n.append(k instanceof Node ? k : String(k)); });
    return n;
  };
  E.$ = (s, root = document) => root.querySelector(s);
  E.show = (node, on) => { node.hidden = !on; };

  E.randomKey = function (n = 32) {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return [...a].map((b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'[b % 64]).join('');
  };
  E.store = {
    get(k) { try { return localStorage.getItem('dd.' + k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem('dd.' + k); else localStorage.setItem('dd.' + k, v); } catch (e) {} },
  };

  // ---------- Verbindung ----------
  // Baut die WebSocket-Verbindung auf und hält sie: nach einem Abbruch automatisch neu verbinden,
  // dabei schickt hello() jedes Mal die Anmeldung (Host-Schlüssel bzw. Geräteschlüssel).
  // Status für onStatus: 'online' | 'offline' (verbindet neu) | 'replaced' (in anderem Tab/Gerät
  // geöffnet, wartet auf retry()) | 'stopped' (Fehler, z. B. Raum weg).
  E.connect = function ({ hello, onMessage, onStatus }) {
    const SILENT_MS = 40_000; // Server schickt alle 15 s ein Lebenszeichen
    let ws = null;
    let tries = 0;
    let stopped = false;
    let offset = 0;
    let lastMsg = Date.now();
    let retryTimer = null;
    const status = (st) => onStatus && onStatus(st);
    function open() {
      if (stopped) return;
      clearTimeout(retryTimer);
      const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/ws';
      const sock = (ws = new WebSocket(url));
      lastMsg = Date.now();
      sock.onopen = () => { tries = 0; status('online'); sock.send(JSON.stringify(hello())); };
      sock.onmessage = (ev) => {
        lastMsg = Date.now();
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === 'state' && m.s && typeof m.s.now === 'number') offset = m.s.now - Date.now();
        if (m.t === 'error' && m.fatal) stopped = true;
        onMessage(m);
      };
      sock.onclose = (ev) => {
        if (sock !== ws) return; // schon durch eine neue Verbindung ersetzt
        if (ev.code === 4009) { stopped = true; status('replaced'); return; }
        status(stopped ? 'stopped' : 'offline');
        if (stopped) return;
        tries++;
        retryTimer = setTimeout(open, Math.min(8000, 500 * tries));
      };
    }
    // Hängende Verbindung (Handy-Standby, WLAN-Wechsel): Der Browser merkt das oft erst nach
    // Minuten. Darum alte Verbindung fallen lassen und sofort neu verbinden.
    function reopen() {
      if (stopped) return;
      const old = ws;
      ws = null;
      if (old) { try { old.close(); } catch (e) {} }
      status('offline');
      tries = 0;
      open();
    }
    open();
    setInterval(() => { if (ws && ws.readyState === 1 && Date.now() - lastMsg > SILENT_MS) reopen(); }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || stopped || !ws) return;
      if (ws.readyState > 1) { tries = 0; open(); return; }
      // Zurück aus dem Standby: kurz anklopfen; kommt keine Antwort, neu verbinden
      if (ws.readyState === 1) {
        const sent = Date.now();
        try { ws.send(JSON.stringify({ op: 'ping' })); } catch (e) {}
        setTimeout(() => { if (lastMsg < sent && ws && ws.readyState === 1) reopen(); }, 4000);
      }
    });
    return {
      send(obj) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; } return false; },
      serverNow: () => Date.now() + offset,
      stop() { stopped = true; clearTimeout(retryTimer); try { ws.close(); } catch (e) {} },
      retry() { stopped = false; tries = 0; open(); },
    };
  };

  // Hinweis, wenn dieselbe Person den Raum in einem anderen Tab oder auf einem anderen Gerät
  // geöffnet hat. Diese Seite verbindet sich erst wieder, wenn man hier weitermachen will.
  E.replaced = function (on, getConn) {
    let n = E.$('#replaced');
    if (!on) { if (n) n.remove(); return; }
    if (n) return;
    n = E.el('div.replaced', { id: 'replaced', role: 'alertdialog', 'aria-labelledby': 'replacedText' },
      E.el('div.replaced-box',
        E.el('p', { id: 'replacedText' }, 'Du bist in einem anderen Fenster oder auf einem anderen Gerät weiter dabei.'),
        E.el('button.primary', { type: 'button', onclick: () => { n.remove(); getConn().retry(); } }, 'Hier weitermachen')));
    document.body.append(n);
  };

  // ---------- Countdown ----------
  // Zeigt die Restzeit bis deadline (Serverzeit) in node an; Rückgabe: Funktion zum Stoppen
  E.countdown = function (node, deadline, conn, onTick) {
    let last = null;
    function step() {
      const left = Math.max(0, Math.ceil((deadline - conn.serverNow()) / 1000));
      if (left !== last) {
        last = left;
        node.textContent = String(left);
        node.classList.toggle('urgent', left <= 5);
        onTick && onTick(left);
      }
    }
    step();
    const t = setInterval(step, 200);
    return () => clearInterval(t);
  };

  // ---------- Sounds (Web Audio, selbst erzeugt, keine Dateien) ----------
  let ctx = null;
  E.sound = {
    muted: E.store.get('muted') === '1',
    log: [], // für Tests: welche Sounds gespielt wurden
    unlock() {
      try {
        if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
      } catch (e) { ctx = null; }
    },
    setMuted(v) { this.muted = v; E.store.set('muted', v ? '1' : null); },
    play(kind) {
      this.log.push(kind);
      if (this.muted) return;
      this.unlock();
      if (!ctx) return;
      const t0 = ctx.currentTime + 0.02;
      const tone = (freq, start, dur, type = 'triangle', vol = 0.25, slideTo) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq, t0 + start);
        if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + start + dur);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.exponentialRampToValueAtTime(vol, t0 + start + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
        o.connect(g).connect(ctx.destination);
        o.start(t0 + start);
        o.stop(t0 + start + dur + 0.05);
      };
      // Knacken: kurzes gefiltertes Rauschen (Leben weg)
      const crack = (start, dur, vol = 0.5) => {
        const len = Math.floor(ctx.sampleRate * dur);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3) * (Math.random() < 0.15 ? 1 : 0.3);
        const s = ctx.createBufferSource();
        const f = ctx.createBiquadFilter();
        const g = ctx.createGain();
        f.type = 'highpass';
        f.frequency.value = 900;
        g.gain.value = vol;
        s.buffer = buf;
        s.connect(f).connect(g).connect(ctx.destination);
        s.start(t0 + start);
      };
      if (kind === 'right') { tone(659, 0, 0.14); tone(880, 0.1, 0.14); tone(1319, 0.2, 0.35, 'sine', 0.22); }
      else if (kind === 'wrong') { tone(220, 0, 0.45, 'sawtooth', 0.16, 110); tone(233, 0, 0.45, 'square', 0.06, 116); }
      else if (kind === 'life') { crack(0, 0.25); crack(0.18, 0.4, 0.4); tone(180, 0.05, 0.6, 'sine', 0.2, 60); }
      else if (kind === 'tie') { tone(740, 0, 0.15, 'square', 0.1); tone(740, 0.2, 0.15, 'square', 0.1); tone(988, 0.4, 0.3, 'square', 0.1); }
      else if (kind === 'over') { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.13, 0.3)); }
      else if (kind === 'tick') tone(1200, 0, 0.05, 'square', 0.05);
      else if (kind === 'joker') { [587, 784, 659, 988].forEach((f, i) => tone(f, i * 0.07, 0.12, 'triangle', 0.18)); }
      else if (kind === 'turn') { tone(988, 0, 0.12, 'sine', 0.2); tone(1319, 0.12, 0.2, 'sine', 0.2); }
    },
  };
  // Browser erlauben Ton erst nach einer Berührung: beim ersten Tippen freischalten
  ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => E.sound.unlock(), { once: true, capture: true }));

  // Ton-an/aus-Knopf
  E.muteButton = function () {
    const b = E.el('button.ghost.mute', { type: 'button', 'aria-pressed': String(!E.sound.muted) });
    const paint = () => { b.textContent = E.sound.muted ? 'Ton aus' : 'Ton an'; b.setAttribute('aria-pressed', String(!E.sound.muted)); };
    b.addEventListener('click', () => { E.sound.setMuted(!E.sound.muted); paint(); });
    paint();
    return b;
  };

  // Sounds genau einmal pro Ereignis (seq), auch wenn der Zustand mehrfach ankommt
  let lastEvent;
  E.soundFor = function (s) {
    const seq = s.event ? s.event.seq : 0;
    // erster Zustand nach dem Laden: nichts nachspielen
    if (lastEvent !== undefined && seq !== lastEvent && seq === s.seq) E.sound.play(s.event.kind);
    lastEvent = seq;
  };

  // ---------- Anzeige ----------
  // Leben als Herzen: volle und verlorene (Umriss, durchgestrichen)
  const HEART = 'M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.6 4.5c2.2 0 3.7 1.3 5.4 3.3 1.7-2 3.2-3.3 5.4-3.3 3.6 0 5.7 3.8 4.2 7.2C19.5 16.4 12 21 12 21z';
  E.heart = function (cls) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', HEART);
    svg.append(path);
    return svg;
  };
  E.lives = function (p, max) {
    const box = E.el('span.lives', { 'aria-label': `${p.lives} von ${max} Leben`, role: 'img' });
    for (let i = 0; i < max; i++) box.append(E.heart('life' + (i < p.lives ? '' : ' broken')));
    return box;
  };

  // Ein Kreis pro Frage der Runde: leer = noch nicht dran, grün = richtig, rot = falsch, grau = übersprungen
  E.rounds = function (list, count) {
    const right = list.filter((h) => h.verdict === 'right').length;
    const wrong = list.filter((h) => h.verdict === 'wrong').length;
    const box = E.el('span.qdots', { role: 'img', 'aria-label': `${right} richtig, ${wrong} falsch, ${Math.max(0, count - list.length)} offen` });
    for (let i = 0; i < Math.max(count, list.length); i++) {
      const v = list[i] ? (list[i].verdict || 'skip') : 'open';
      box.append(E.el('span.qdot.' + v));
    }
    return box;
  };

  // Antwortzettel (Karopapier). verdict: 'right' | 'wrong' | undefined; mark: Rotstift-Marke zeichnen
  E.slip = function (answer, { verdict, mark = false, emptyText = 'Keine Antwort' } = {}) {
    const has = !!answer;
    const p = E.el('p.answer.slip' + (has ? '' : '.empty') + (verdict ? '.' + verdict : ''), E.el('span.txt', has ? answer : emptyText));
    if (mark && (verdict === 'right' || verdict === 'wrong')) p.append(E.mark(verdict));
    return p;
  };

  // Haken (richtig) oder Durchstreichen (falsch) als SVG, wie mit dem Stift gezogen
  E.mark = function (kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'mark ' + kind);
    svg.setAttribute('aria-hidden', 'true');
    const lines = kind === 'right'
      ? { box: '0 0 40 40', d: ['M5 22 L15 33 L36 5'] }
      : { box: '0 0 100 40', d: ['M2 26 C 20 14, 34 30, 52 18 S 82 10, 98 20', 'M4 14 C 30 24, 60 8, 96 30'] };
    svg.setAttribute('viewBox', lines.box);
    svg.setAttribute('preserveAspectRatio', kind === 'right' ? 'xMidYMid meet' : 'none');
    lines.d.forEach((d) => {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(path);
    });
    return svg;
  };

  // Fragen eines Spielers in dieser Runde: Frage + Haken (richtig) / Kreuz (falsch)
  E.qlog = function (list) {
    return E.el('ul.qlog', list.map((h) => E.el('li.' + (h.verdict || 'skip'),
      E.el('span.v', { 'aria-label': E.verdictText(h.verdict) }, h.verdict === 'right' ? '✓' : h.verdict === 'wrong' ? '✗' : '–'),
      E.el('span.q', h.question))));
  };

  // Strichliste: je fünf Stimmen ein Bündel (vier Striche, einer quer)
  E.tally = function (n) {
    const box = E.el('span.strokes', { 'aria-label': `${n} ${n === 1 ? 'Stimme' : 'Stimmen'}`, role: 'img' });
    if (!n) box.append(E.el('span.none', 'keine Stimme'));
    for (let left = n; left > 0; left -= 5) {
      const k = Math.min(5, left);
      const g = E.el('span.five' + (k === 5 ? '.full' : ''));
      for (let i = 0; i < Math.min(k, 4); i++) g.append(E.el('span.stroke'));
      box.append(g);
    }
    return box;
  };

  E.nameOf = (s, id) => { const p = s.players.find((x) => x.id === id); return p ? p.name : '?'; };
  E.verdictText = (v) => (v === 'right' ? 'Richtig' : v === 'wrong' ? 'Falsch' : 'Übersprungen');

})();
