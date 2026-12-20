// Browser-Test Modus „Alle tippen“: Host und drei Handys, eine Frage für alle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from '../../server.mjs';

const PW = 'e2e-passwort-123';
const SHOTS = process.env.SHOTS; // Ordner für Screenshots (nur lokal)
let srv, browser, base;
const problems = [];

test.before(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', env: { SITE_PASSWORD: PW } });
  base = `http://127.0.0.1:${srv.port}`;
  browser = await chromium.launch();
});
test.after(async () => { await browser?.close(); await srv?.close(); });

async function newPage(viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  await page.goto(base + '/__login');
  await page.fill('input[name=password]', PW);
  await Promise.all([page.waitForURL(base + '/'), page.click('button[type=submit]')]);
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

test('Alle tippen: gleiche Frage, Antworten eintippen, Host bewertet, Abstimmung mit Antworten', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();

  await host.fill('#qtext', JSON.stringify({ title: 'Test', questions: [{ q: 'Hauptstadt von Kanada?', a: 'Ottawa' }] }));
  await host.click('#qsave');
  await host.locator('#qinfo').filter({ hasText: '1 Fragen' }).waitFor();

  await host.selectOption('select[data-key=mode]', 'typed');
  await host.locator('label', { hasText: 'Fragen pro Runde' }).waitFor();
  await host.fill('input[data-key=perPlayer]', '1');
  await host.locator('input[data-key=perPlayer]').dispatchEvent('change');
  await host.locator('body').click({ position: { x: 5, y: 300 } });

  const names = ['Anna', 'Ben', 'Cem'];
  const players = {};
  for (const n of names) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    players[n] = p;
  }
  await shot(host, 'tippen-lobby-host');
  await host.locator('button', { hasText: 'Spiel starten (3 Spieler)' }).click();

  await host.locator('.stage h1', { hasText: 'Frage für alle' }).waitFor();
  assert.equal(await host.locator('button', { hasText: 'Spieler überspringen' }).count(), 0);
  await host.click('text=Frage stellen');

  // Alle sehen dieselbe Frage mit Eingabefeld, kein Joker
  for (const n of names) {
    await players[n].locator('.question', { hasText: 'Hauptstadt von Kanada?' }).waitFor();
    await players[n].locator('.typed-input').waitFor();
    assert.equal(await players[n].locator('.joker').count(), 0);
  }
  // Ben tippt schon, während Anna abgibt: sein Text bleibt stehen
  await players.Ben.fill('.typed-input', 'Toron');
  await players.Anna.fill('.typed-input', 'ottawa');
  await players.Anna.click('text=Abschicken');
  await players.Anna.locator('.slip', { hasText: 'ottawa' }).waitFor();
  await players.Ben.locator('.done-count', { hasText: '1 von 3' }).waitFor();
  assert.equal(await players.Ben.inputValue('.typed-input'), 'Toron');
  await shot(players.Ben, 'tippen-handy-eingabe');
  // Niemand sieht Annas Antwort vorab
  assert.ok(!(await players.Ben.textContent('body')).includes('ottawa'));
  await host.locator('.done-list li.done', { hasText: 'Anna' }).waitFor();
  assert.ok(!(await host.textContent('.stage')).includes('ottawa'));
  await shot(host, 'tippen-host-warten');
  await players.Ben.type('.typed-input', 'to');
  await players.Ben.keyboard.press('Enter');
  await players.Ben.locator('.slip', { hasText: 'Toronto' }).waitFor();
  // Cem antwortet nicht, Host beendet die Zeit
  await host.click('text=Zeit beenden, Antworten zeigen');
  await host.locator('.stage h1', { hasText: 'Antworten bewerten' }).waitFor();
  await host.locator('.answers .tag.match').waitFor(); // „ottawa“ passt zur Lösung
  await shot(host, 'tippen-host-bewerten');
  await host.click('text=1 wie Lösung: richtig');
  await host.click('button[aria-label="Ben: falsch"]');
  await host.locator('button', { hasText: 'Auflösen' }).click();

  await players.Anna.locator('.reveal h1', { hasText: 'Richtig!' }).waitFor();
  await players.Ben.locator('.reveal h1', { hasText: 'Falsch' }).waitFor();
  await players.Cem.locator('.answers .slip', { hasText: 'Toronto' }).waitFor();
  await players.Cem.locator('.answers .slip', { hasText: 'keine Antwort' }).waitFor();
  await host.locator('.reveal h1', { hasText: '1 von 3 richtig' }).waitFor();
  await shot(players.Cem, 'tippen-handy-aufloesung');
  await shot(host, 'tippen-host-aufloesung');
  assert.ok((await players.Anna.evaluate(() => E.sound.log)).includes('right'));
  assert.ok((await players.Ben.evaluate(() => E.sound.log)).includes('wrong'));

  // Abstimmung zeigt die getippten Antworten
  await host.keyboard.press(' ');
  await players.Anna.locator('.vote-list .qlog .a', { hasText: 'Toronto' }).waitFor();
  await shot(players.Anna, 'tippen-handy-abstimmung');
  await players.Anna.click('.vote-list button:has-text("Ben")');
  await players.Ben.click('.vote-list button:has-text("Cem")');
  await players.Cem.click('.vote-list button:has-text("Ben")');
  await host.click('.host-votes button:has-text("Ben")');
  await host.locator('.result').waitFor();
  await players.Ben.locator('.result h1', { hasText: 'Du verlierst ein Leben' }).waitFor();

  assert.deepEqual(problems, []);
});
