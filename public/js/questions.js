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

  E.questions = { parse, load, save, toText, pickRandom };
})();
