// Fragenpool des Hosts: bleibt nur in diesem Browser (localStorage), geht nie an den Server.
// Erst wenn der Host eine Frage stellt, schickt er ihren Text (ohne Lösung) an die Spieler.
//
// Formate:
//   JSON  { "title": "…", "questions": [{ "q": "Frage", "a": "Lösung", "note": "Hinweis für dich" }] }
//         oder einfach eine Liste [{ "q", "a" }, …]
//         oder ein Jeopardy-Set/-Pool ({ rounds|categories: … clues: [{ q, a, note }] })
//   Text  eine Frage pro Zeile, Lösung optional mit | dahinter: "Hauptstadt von Kanada? | Ottawa"
(function () {
  const KEY = 'pool';
  const MAX = 2000;
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

  function item(o) {
    if (!o || typeof o !== 'object') return null;
    const q = str(o.q ?? o.question ?? o.frage, 300);
    if (!q) return null;
    return { q, a: str(o.a ?? o.answer ?? o.antwort ?? o.loesung, 300), note: str(o.note ?? o.hinweis, 500), used: !!o.used };
  }

  function parseJson(data) {
    let list = [];
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.questions)) list = data.questions;
    else if (data && typeof data === 'object') {
      const cats = [];
      if (Array.isArray(data.categories)) cats.push(...data.categories);
      if (Array.isArray(data.rounds)) data.rounds.forEach((r) => Array.isArray(r && r.categories) && cats.push(...r.categories));
      cats.forEach((c) => Array.isArray(c && c.clues) && list.push(...c.clues));
    }
    return list.map(item).filter(Boolean).slice(0, MAX);
  }

  function parseText(text) {
    return text.split(/\r?\n/).map((line) => {
      const [q, ...rest] = line.split('|');
      return item({ q, a: rest.join('|') });
    }).filter(Boolean).slice(0, MAX);
  }

  /** Text aus Datei oder Textfeld: erst als JSON versuchen, sonst Zeilen */
  function parse(text) {
    const t = String(text || '').trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { return parseJson(JSON.parse(t)); } catch (e) { /* doch Text */ }
    }
    return parseText(t);
  }

  function load() {
    try { const v = JSON.parse(E.store.get(KEY) || '[]'); return Array.isArray(v) ? v.map(item).filter(Boolean) : []; } catch (e) { return []; }
  }
  function save(list) { E.store.set(KEY, JSON.stringify(list)); }

  function toText(list) { return list.map((x) => (x.a ? `${x.q} | ${x.a}` : x.q)).join('\n'); }

  // Zufällige noch offene Frage (außer der gerade angezeigten), oder null
  function pickRandom(list, exceptIndex = -1) {
    const open = list.map((x, i) => i).filter((i) => !list[i].used && i !== exceptIndex);
    const pool = open.length ? open : list.map((x, i) => i).filter((i) => !list[i].used);
    if (!pool.length) return -1;
    const r = new Uint32Array(1);
    crypto.getRandomValues(r);
    return pool[r[0] % pool.length];
  }

  // ---------- Dubletten ----------
  // Vergleich ohne Groß-/Kleinschreibung, Umlaute, Satzzeichen und Füllwörter.
  const STOP = new Set('der die das den dem des ein eine einer eines einem einen und oder ist sind war waren wird werden hat haben wie was wer wo wann welche welcher welches welchen welchem heißt nennt man von vom zu zum zur im in an am auf aus mit für bei es sich nicht auch als nach'.split(' '));
  function norm(t) {
    return String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function words(t) { return new Set(norm(t).split(' ').filter((w) => w.length > 1 && !STOP.has(w))); }
  function overlap(a, b) {
    if (!a.size || !b.size) return 0;
    let n = 0;
    a.forEach((w) => { if (b.has(w)) n++; });
    return n / (a.size + b.size - n);
  }
  /** Gleiche Frage (nach norm) oder sehr ähnliche Frage, bei gleicher Lösung reicht weniger Ähnlichkeit */
  function similar(x, y, wx = words(x.q), wy = words(y.q)) {
    const nx = norm(x.q);
    if (!nx) return '';
    if (nx === norm(y.q)) return 'gleich';
    const o = overlap(wx, wy);
    const sameA = !!x.a && norm(x.a) === norm(y.a);
    return o >= 0.75 || (sameA && o >= 0.4) ? 'ähnlich' : '';
  }
  /** Für jede Frage der Liste: Index der ersten früheren Frage, der sie gleicht ({ of, kind }) */
  function dupes(list) {
    const w = list.map((x) => words(x.q));
    const out = new Map();
    for (let i = 0; i < list.length; i++) {
      for (let j = 0; j < i; j++) {
        const kind = similar(list[i], list[j], w[i], w[j]);
        if (kind) { out.set(i, { of: j, kind }); break; }
      }
    }
    return out;
  }
  /** Neue Fragen gegen die vorhandene Liste prüfen: was ist neu, was gibt es schon (gleich/ähnlich) */
  function compare(list, incoming) {
    const all = list.slice();
    const w = all.map((x) => words(x.q));
    const fresh = [];
    const same = [];
    const near = [];
    incoming.forEach((x) => {
      const wx = words(x.q);
      let hit = null;
      for (let j = 0; j < all.length && !hit; j++) {
        const kind = similar(x, all[j], wx, w[j]);
        if (kind) hit = { item: x, of: all[j], kind };
      }
      if (hit) (hit.kind === 'gleich' ? same : near).push(hit);
      else { fresh.push(x); all.push(x); w.push(wx); }
    });
    return { fresh, same, near };
  }

  /** Export als JSON im selben Format, das Claude für neue Fragen benutzt */
  function toJson(list, title = 'Dumb and Dumber – Fragenpool') {
    return JSON.stringify({
      title,
      questions: list.map((x) => {
        const o = { q: x.q, a: x.a };
        if (x.note) o.note = x.note;
        if (x.used) o.used = true;
        return o;
      }),
    }, null, 1);
  }

  E.questions = { MAX, parse, load, save, toText, toJson, pickRandom, item, norm, dupes, compare };
})();
