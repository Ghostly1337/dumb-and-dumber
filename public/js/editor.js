// Fragen-Editor: den Fragenpool ansehen, korrigieren, löschen, JSON importieren und exportieren.
// Arbeitet auf derselben Liste wie die Fragenliste beim Spiel leiten (localStorage 'dd.pool').
// Alles aus den Fragen nur per textContent/value ins DOM.
(function () {
  const { el, $ } = E;
  const Q = E.questions;
  const PAGE = 100;

  let list = Q.load();
  let filter = 'all';
  let query = '';
  let shown = PAGE;
  let dupes = new Map();
  let rows = []; // gerade sichtbare Zeilen: { x, li, tag, check }
  let pending = null; // geprüfter Import, wartet auf Entscheidung

  // ---------- Speichern ----------
  let saveTimer = null;
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    Q.save(list.filter((x) => x.q.trim()));
  }
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 300); }
  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(); });

  // ---------- Hinweise ----------
  let toastTimer = null;
  function toast(text, action) {
    let t = $('#toast');
    if (!t) { t = el('div.toast', { id: 'toast', role: 'status' }); document.body.append(t); }
    t.replaceChildren(...[el('span', text), action ? el('button.toast-action', { type: 'button', onclick: () => { t.hidden = true; action.run(); } }, action.label) : null].filter(Boolean));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, action ? 7000 : 3500);
  }

  function summary() {
    const filled = list.filter((x) => x.q.trim());
    const open = filled.filter((x) => !x.used).length;
    const parts = filled.length ? [`${filled.length} Fragen`, `${open} offen`] : ['Noch keine Fragen. Importier eine JSON-Datei oder leg eine neue Frage an.'];
    if (dupes.size) parts.push(`${dupes.size} doppelt`);
    $('#summary').textContent = parts.join(' · ');
  }

  // ---------- Liste ----------
  let dupeOf = new Set(); // Fragen, die eine spätere Dublette haben
  function dupeText(d) {
    const n = d.of + 1;
    return d.kind === 'gleich' ? `Gleiche Frage wie Nr. ${n}` : `Ähnlich wie Nr. ${n}`;
  }
  function computeDupes() {
    dupes = Q.dupes(list);
    dupeOf = new Set([...dupes.values()].map((d) => d.of));
  }
  function refreshDupes(recompute = true) {
    if (recompute) computeDupes();
    rows.forEach((r) => {
      const d = dupes.get(list.indexOf(r.x));
      r.tag.hidden = !d;
      r.tag.textContent = d ? dupeText(d) : '';
      r.li.classList.toggle('dupe', !!d);
    });
    summary();
  }

  function matches(x, i) {
    if (filter === 'open' && x.used) return false;
    if (filter === 'used' && !x.used) return false;
    if (filter === 'dupes' && !dupes.has(i) && !dupeOf.has(i)) return false;
    if (!query) return true;
    const q = Q.norm(query);
    return [x.q, x.a, x.note].some((t) => Q.norm(t).includes(q));
  }

  function field(tag, x, key, label, attrs = {}) {
    const n = el(tag, { 'aria-label': label, placeholder: label, spellcheck: tag === 'textarea' ? 'true' : 'false', maxlength: key === 'note' ? 500 : 300, ...attrs });
    n.value = x[key] || '';
    n.addEventListener('input', () => { x[key] = n.value; saveSoon(); });
    n.addEventListener('change', () => {
      x[key] = n.value.trim();
      n.value = x[key];
      saveNow();
      if (key === 'q' || key === 'a') refreshDupes();
      else summary();
    });
    return n;
  }

  function row(x, i) {
    const tag = el('button.tag.danger.dupe-tag', { type: 'button', hidden: true, onclick: () => showPair(list.indexOf(x)) });
    const check = el('input', { type: 'checkbox', checked: x.used, onchange: (e) => { x.used = e.target.checked; li.classList.toggle('used', x.used); saveNow(); summary(); } });
    const li = el('li.eitem' + (x.used ? '.used' : ''),
      el('span.enum', String(i + 1)),
      el('div.efields',
        field('textarea', x, 'q', 'Frage', { rows: 2, class: 'eq' }),
        el('div.ehalf',
          el('label.elabel', el('span', 'Lösung'), field('input', x, 'a', 'Lösung', { class: 'ea' })),
          el('label.elabel', el('span', 'Notiz für dich'), field('input', x, 'note', 'Notiz für dich', { class: 'en' }))),
        el('div.row.emeta',
          el('label.echeck', check, 'Schon gestellt'),
          tag,
          el('span.spacer'),
          el('button.ghost.danger.mini', { type: 'button', onclick: () => remove(x), 'aria-label': 'Frage löschen: ' + (x.q || 'leer') }, 'Löschen'))));
    return { x, li, tag, check };
  }

  function render() {
    computeDupes();
    rows = [];
    let found = 0;
    list.forEach((x, i) => {
      if (!matches(x, i)) return;
      if (found++ < shown) rows.push(row(x, i));
    });
    const items = rows.map((r) => r.li);
    if (!found && list.length) items.push(el('li.qmore.hint', query ? 'Keine Frage passt zur Suche.' : filter === 'dupes' ? 'Keine doppelten Fragen gefunden.' : filter === 'used' ? 'Noch keine Frage gestellt.' : 'Alle Fragen sind gestellt.'));
    $('#list').replaceChildren(...items);
    const more = $('#more');
    more.hidden = found <= shown;
    more.textContent = `Mehr zeigen (${found - shown} weitere)`;
    refreshDupes(false);
  }

  // Doppelte Frage antippen: beide nebeneinander zeigen
  function showPair(i) {
    const d = dupes.get(i);
    if (!d) return;
    setFilter('dupes');
    query = '';
    $('#search').value = '';
    render();
    const r = rows.find((x) => x.x === list[d.of]);
    if (r) r.li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function remove(x) {
    const i = list.indexOf(x);
    if (i < 0) return;
    list.splice(i, 1);
    saveNow();
    render();
    toast(x.q ? `Gelöscht: ${x.q.slice(0, 60)}${x.q.length > 60 ? '…' : ''}` : 'Leere Frage entfernt.', x.q ? {
      label: 'Rückgängig',
      run: () => { list.splice(Math.min(i, list.length), 0, x); saveNow(); render(); },
    } : null);
  }

  function setFilter(f) {
    filter = f;
    shown = PAGE;
    document.querySelectorAll('.seg [data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === f)));
  }

  // ---------- Neue Frage ----------
  $('#add').addEventListener('click', () => {
    if (list.length >= Q.MAX) return toast(`Höchstens ${Q.MAX} Fragen.`);
    const x = { q: '', a: '', note: '', used: false };
    list.unshift(x);
    setFilter('all');
    query = '';
    $('#search').value = '';
    render();
    const r = rows.find((y) => y.x === x);
    if (r) r.li.querySelector('.eq').focus();
  });

  // ---------- Import ----------
  // Erst prüfen und zeigen, was neu ist, dann entscheidet der Host: neue dazu oder Liste ersetzen.
  function review(incoming, source) {
    const filled = list.filter((x) => x.q.trim());
    if (!incoming.length) { pending = null; renderReview(); return toast(`In ${source} wurden keine Fragen gefunden.`); }
    pending = { incoming, source, ...Q.compare(filled, incoming) };
    renderReview();
    $('#review').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function pairList(title, hits, open) {
    if (!hits.length) return null;
    return el('details.ed-pairs', { open },
      el('summary', `${title} (${hits.length})`),
      el('ul', hits.slice(0, 50).map((h) => el('li',
        el('span.qq', h.item.q),
        el('span.hint', (h.kind === 'gleich' ? 'Schon da: ' : 'Ähnlich: ') + h.of.q)))));
  }

  function renderReview() {
    const box = $('#review');
    if (!pending) { box.hidden = true; box.replaceChildren(); return; }
    const { fresh, same, near, incoming, source } = pending;
    const room = Q.MAX - list.filter((x) => x.q.trim()).length;
    const n = (k) => `${k} ${k === 1 ? 'Frage' : 'Fragen'}`;
    box.hidden = false;
    box.replaceChildren(...[
      el('h2', `Import aus ${source}`),
      el('p', `${n(incoming.length)} gefunden: ${fresh.length} neu, ${same.length} schon vorhanden, ${near.length} ähnlich.`),
      pairList('Ähnlich zu vorhandenen, bitte kurz ansehen', near, true),
      pairList('Gibt es schon, wird übersprungen', same, false),
      fresh.length > room ? el('p.hint.error', `Es passen nur noch ${room} Fragen in die Liste (höchstens ${Q.MAX}).`) : null,
      el('div.row',
        el('button.primary', { type: 'button', disabled: !fresh.length, onclick: () => apply(fresh) }, `${n(fresh.length)} hinzufügen`),
        near.length ? el('button', { type: 'button', onclick: () => apply(fresh.concat(near.map((h) => h.item))) }, `Mit ähnlichen (${fresh.length + near.length})`) : null,
        el('button', { type: 'button', onclick: () => replaceAll(incoming) }, `Liste ersetzen (${incoming.length})`),
        el('button.ghost', { type: 'button', onclick: () => { pending = null; renderReview(); } }, 'Abbrechen')),
    ].filter(Boolean));
  }

  function apply(items) {
    const room = Q.MAX - list.filter((x) => x.q.trim()).length;
    const add = items.slice(0, Math.max(0, room)).map((x) => ({ ...x }));
    list.push(...add);
    pending = null;
    saveNow();
    renderReview();
    setFilter('all');
    render();
    toast(`${add.length} ${add.length === 1 ? 'Frage' : 'Fragen'} hinzugefügt.`);
  }

  function replaceAll(items) {
    const before = list.slice();
    // „Gestellt“ bleibt erhalten, wenn dieselbe Frage wieder auftaucht
    const used = new Set(before.filter((x) => x.used).map((x) => Q.norm(x.q)));
    list = items.slice(0, Q.MAX).map((x) => ({ ...x, used: x.used || used.has(Q.norm(x.q)) }));
    pending = null;
    saveNow();
    renderReview();
    setFilter('all');
    render();
    toast(`Liste ersetzt: ${list.length} Fragen.`, { label: 'Rückgängig', run: () => { list = before; saveNow(); render(); } });
  }

  $('#file').addEventListener('change', async (ev) => {
    const files = [...ev.target.files];
    ev.target.value = '';
    if (!files.length) return;
    if (files.some((f) => f.size > 2_000_000)) return toast('Eine Datei ist zu groß (max. 2 MB).');
    const texts = await Promise.all(files.map((f) => f.text()));
    review(texts.flatMap((t) => Q.parse(t)).slice(0, Q.MAX), files.length === 1 ? files[0].name : `${files.length} Dateien`);
  });

  const paste = $('#paste');
  function setPaste(on) {
    paste.hidden = !on;
    $('#pasteToggle').setAttribute('aria-expanded', String(on));
    if (on) $('#pasteText').focus();
  }
  $('#pasteToggle').addEventListener('click', () => setPaste(paste.hidden));
  $('#pasteCancel').addEventListener('click', () => setPaste(false));
  $('#pasteCheck').addEventListener('click', () => {
    const items = Q.parse($('#pasteText').value);
    if (items.length) { $('#pasteText').value = ''; setPaste(false); }
    review(items, 'dem eingefügten Text');
  });

  // ---------- Export ----------
  $('#export').addEventListener('click', () => {
    saveNow();
    const filled = list.filter((x) => x.q.trim());
    if (!filled.length) return toast('Die Liste ist noch leer.');
    const blob = new Blob([Q.toJson(filled)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: `fragen-${new Date().toISOString().slice(0, 10)}.json`, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  // ---------- Filter, Suche, Fuß ----------
  $('#search').addEventListener('input', (e) => { query = e.target.value.trim(); shown = PAGE; render(); });
  document.querySelectorAll('.seg [data-filter]').forEach((b) => b.addEventListener('click', () => { setFilter(b.dataset.filter); render(); }));
  $('#more').addEventListener('click', () => { shown += PAGE; render(); });
  $('#resetUsed').addEventListener('click', () => {
    if (!list.some((x) => x.used)) return toast('Es ist keine Frage als gestellt markiert.');
    list.forEach((x) => { x.used = false; });
    saveNow();
    render();
    toast('Alle Fragen sind wieder offen.');
  });
  // Zweimal tippen statt Bestätigungsdialog
  let clearArmed = null;
  $('#clear').addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (!list.length) return toast('Die Liste ist schon leer.');
    if (!clearArmed) {
      b.textContent = 'Wirklich alle löschen? Nochmal tippen';
      b.classList.add('armed');
      clearArmed = setTimeout(() => { clearArmed = null; b.textContent = 'Liste leeren'; b.classList.remove('armed'); }, 4000);
      return;
    }
    clearTimeout(clearArmed);
    clearArmed = null;
    b.textContent = 'Liste leeren';
    b.classList.remove('armed');
    replaceAll([]);
  });

  // Fragenliste beim Spiel leiten in einem anderen Tab hakt Fragen ab: hier mitziehen.
  window.addEventListener('storage', (e) => {
    if (e.key !== 'dd.pool') return;
    const fresh = Q.load();
    if ($('#list').contains(document.activeElement)) {
      // gerade am Tippen: nur „gestellt“ übernehmen, nichts neu aufbauen
      const used = new Map(fresh.map((x) => [x.q, x.used]));
      rows.forEach((r) => { if (used.has(r.x.q)) { r.x.used = used.get(r.x.q); r.check.checked = r.x.used; r.li.classList.toggle('used', r.x.used); } });
      summary();
      return;
    }
    list = fresh;
    render();
  });

  render();
})();
