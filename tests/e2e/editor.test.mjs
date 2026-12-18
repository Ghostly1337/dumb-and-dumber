// Browser-Test: Fragen-Editor (/editor.html) mit Import, Dubletten, Bearbeiten, Löschen, Export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from '../../server.mjs';
import { pathAllowed } from '../../middleware.js';

const PW = 'e2e-passwort-123';
let srv, browser, base;
const problems = [];

test.before(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', env: { SITE_PASSWORD: PW } });
  base = `http://127.0.0.1:${srv.port}`;
  browser = await chromium.launch();
});
test.after(async () => { await browser?.close(); await srv?.close(); });

async function login(viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  await page.goto(base + '/__login');
  await page.fill('input[name=password]', PW);
  await Promise.all([page.waitForURL(base + '/'), page.click('button[type=submit]')]);
  return page;
}

const pool = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('dd.pool') || '[]'));

test('Editor nur mit Login erreichbar', async () => {
  assert.ok(pathAllowed('/editor.html'));
  assert.ok(pathAllowed('/js/editor.js'));
  const r = await fetch(base + '/editor.html', { redirect: 'manual' });
  assert.ok(!(await r.text()).includes('editor.js'), 'ohne Cookie nur die Login-Seite');
});

test('Fragen-Editor: Import mit Dubletten, bearbeiten, löschen, exportieren, Spiel übernimmt Änderungen', async () => {
  const page = await login();
  await page.goto(base + '/editor.html');
  await page.locator('#summary', { hasText: 'Noch keine Fragen' }).waitFor();

  // 1. Import per Datei (Format wie von Claude erzeugt)
  await page.setInputFiles('#file', {
    name: 'fragen.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ title: 'Test', questions: [
      { q: 'Wie heißt die Hauptstadt von Kanada?', a: 'Ottawa', note: 'Lösung: Ottawa · Falle: Toronto' },
      { q: 'Wie viele Beine hat eine Spinne?', a: '8' },
      { q: '<img src=x onerror=alert(1)>', a: '<b>fett</b>' },
    ] })),
  });
  await page.locator('#review', { hasText: '3 neu, 0 schon vorhanden, 0 ähnlich' }).waitFor();
  await page.click('#review button:has-text("3 Fragen hinzufügen")');
  await page.locator('#summary', { hasText: '3 Fragen · 3 offen' }).waitFor();
  assert.equal((await pool(page)).length, 3);
  // XSS: steht als Text im Feld, kein Element entsteht
  assert.equal(await page.locator('#list img').count(), 0);
  assert.equal(await page.inputValue('.eitem:nth-child(3) .eq'), '<img src=x onerror=alert(1)>');

  // 2. Zweiter Import per Einfügen: gleiche Frage (andere Schreibweise), ähnliche Frage, neue Frage
  await page.click('#pasteToggle');
  await page.fill('#pasteText', JSON.stringify([
    { q: 'wie heisst die Hauptstadt von Kanada', a: 'Ottawa' },
    { q: 'Wie viele Beine hat so eine Spinne eigentlich?', a: '8' },
    { q: 'Welcher Planet ist der größte im Sonnensystem?', a: 'Jupiter' },
  ]));
  await page.click('#pasteCheck');
  await page.locator('#review', { hasText: '1 neu, 1 schon vorhanden, 1 ähnlich' }).waitFor();
  await page.locator('#review details[open]', { hasText: 'Wie viele Beine hat so eine Spinne' }).waitFor();
  assert.ok(!(await page.textContent('#review')).includes('null'), 'keine leeren Platzhalter als Text');
  await page.click('#review button:has-text("1 Frage hinzufügen")');
  await page.locator('#summary', { hasText: '4 Fragen · 4 offen' }).waitFor();
  assert.equal(await page.locator('#review').isHidden(), true);
  assert.equal(await page.textContent('#toast'), '1 Frage hinzugefügt.');

  // 3. Mit ähnlichen übernehmen: Dublette wird markiert und ist im Filter „Doppelt“
  await page.click('#pasteToggle');
  await page.fill('#pasteText', 'Wie viele Beine hat so eine Spinne eigentlich? | 8');
  await page.click('#pasteCheck');
  await page.click('#review button:has-text("Mit ähnlichen (1)")');
  await page.locator('#summary', { hasText: '5 Fragen · 5 offen · 1 doppelt' }).waitFor();
  await page.locator('.eitem.dupe .dupe-tag', { hasText: 'Ähnlich wie Nr. 2' }).waitFor();
  await page.click('.seg button[data-filter=dupes]');
  assert.equal(await page.locator('.eitem').count(), 2);

  // 4. Dublette löschen, rückgängig, wieder löschen
  await page.click('.eitem.dupe button:has-text("Löschen")');
  await page.locator('#summary', { hasText: '4 Fragen · 4 offen' }).waitFor();
  assert.ok(!(await page.textContent('#toast')).includes('null'));
  await page.click('#toast button:has-text("Rückgängig")');
  await page.locator('#summary', { hasText: '5 Fragen' }).waitFor();
  await page.click('.eitem.dupe button:has-text("Löschen")');
  await page.locator('#summary', { hasText: '4 Fragen · 4 offen' }).waitFor();
  assert.equal((await pool(page)).length, 4);

  // 5. Bearbeiten: Lösung korrigieren, Notiz setzen, als gestellt markieren
  await page.click('.seg button[data-filter=all]');
  await page.fill('#search', 'spinne');
  assert.equal(await page.locator('.eitem').count(), 1);
  await page.fill('.eitem .ea', 'Acht');
  await page.fill('.eitem .en', 'Lösung: 8 · Insekten haben 6');
  await page.locator('.eitem .ea').press('Tab');
  await page.check('.eitem input[type=checkbox]');
  await page.fill('#search', '');
  let saved = await pool(page);
  const spinne = saved.find((x) => x.q.includes('Spinne'));
  assert.equal(spinne.a, 'Acht');
  assert.equal(spinne.note, 'Lösung: 8 · Insekten haben 6');
  assert.equal(spinne.used, true);
  await page.locator('#summary', { hasText: '4 Fragen · 3 offen' }).waitFor();

  // 6. Neue Frage anlegen
  await page.click('#add');
  await page.locator('.eitem:first-child .eq').fill('Wie heißt der längste Fluss Deutschlands?');
  await page.locator('.eitem:first-child .ea').fill('Rhein');
  await page.locator('.eitem:first-child .ea').press('Tab');
  await page.locator('#summary', { hasText: '5 Fragen' }).waitFor();
  saved = await pool(page);
  assert.equal(saved[0].q, 'Wie heißt der längste Fluss Deutschlands?');

  // 7. Export: dieselbe Form wie der Import, „gestellt“ bleibt erhalten
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.match(download.suggestedFilename(), /^fragen-\d{4}-\d{2}-\d{2}\.json$/);
  const data = JSON.parse(await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString('utf8')));
  assert.equal(data.questions.length, 5);
  assert.equal(data.questions.find((x) => x.q.includes('Spinne')).used, true);
  assert.equal(data.questions.find((x) => x.q.includes('Kanada')).note, 'Lösung: Ottawa · Falle: Toronto');

  // 8. Spiel leiten im anderen Tab übernimmt Änderungen aus dem Editor sofort
  const host = await page.context().newPage();
  host.on('pageerror', (e) => problems.push('host pageerror: ' + e.message));
  await host.goto(base + '/host.html');
  await host.locator('#qinfo', { hasText: '5 Fragen, 4 offen' }).waitFor();
  await page.click('.eitem:first-child button:has-text("Löschen")');
  await host.locator('#qinfo', { hasText: '4 Fragen, 3 offen' }).waitFor();
  // … und umgekehrt: abhaken in der Fragenliste erscheint im Editor
  await host.locator('.qitem input[type=checkbox]').first().click();
  await page.locator('#summary', { hasText: '4 Fragen · 2 offen' }).waitFor();

  // 9. Liste leeren nur mit zweitem Tippen
  await page.click('#clear');
  assert.equal((await pool(page)).length, 4);
  await page.click('#clear');
  await page.locator('#summary', { hasText: 'Noch keine Fragen' }).waitFor();
  assert.deepEqual(problems, []);
});
