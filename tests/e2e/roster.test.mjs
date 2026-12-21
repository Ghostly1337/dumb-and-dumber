// Browser-Test: Host gibt Spielernamen vor, Spieler tippen am Handy auf ihren Namen (wie in Jeopardy)
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from '../../server.mjs';

const PW = 'e2e-passwort-123';
const SHOTS = process.env.SHOTS_DIR || '';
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
const shot = (p, name) => (SHOTS ? p.screenshot({ path: `${SHOTS}/${name}.png` }) : null);

test('Namensliste: Spieler wählen ihren Namen, belegte sind gesperrt, Neu wählen in der Lobby', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();

  // Host trägt Namen einzeln ein (Enter oder „Hinzufügen“), die Liste gilt sofort; doppelte zählen nicht
  for (const n of ['Anna', 'Ben', '  ', 'Cem']) {
    await host.fill('#rosterInput', n);
    await host.press('#rosterInput', 'Enter');
  }
  await host.locator('.roster-list li', { hasText: 'Cem' }).waitFor();
  await host.fill('#rosterInput', 'ben');
  await host.click('.roster button[type=submit]');
  await host.locator('#rosterStatus', { hasText: '0 von 3 da. Fehlen noch: Anna, Ben, Cem' }).waitFor();

  // Handy über den QR-Link: Knöpfe statt Namensfeld
  const anna = await newPage({ width: 390, height: 800 });
  await anna.goto(`${base}/play.html?r=${room}`);
  await anna.locator('#pickList button.pick', { hasText: 'Ben' }).waitFor();
  assert.equal(await anna.locator('#nameRow').isHidden(), true);
  assert.equal(await anna.locator('#pickList button.pick').count(), 3);
  await shot(anna, 'namen-handy-auswahl');
  await anna.click('#pickList button.pick:has-text("Anna")');
  await anna.locator('#me .pname').filter({ hasText: 'Anna' }).waitFor();
  await host.locator('#rosterStatus', { hasText: '1 von 3 da. Fehlen noch: Ben, Cem' }).waitFor();

  // Code von Hand eingetippt: Liste erscheint, Anna ist belegt
  const ben = await newPage({ width: 390, height: 800 });
  await ben.goto(`${base}/play.html`);
  await ben.fill('#code', room.toLowerCase());
  const taken = ben.locator('#pickList button.pick.taken', { hasText: 'Anna' });
  await taken.waitFor();
  assert.equal(await taken.isDisabled(), true);
  await shot(ben, 'namen-handy-belegt');
  // Verwählt: Cem genommen, in der Lobby neu wählen
  await ben.click('#pickList button.pick:has-text("Cem")');
  await ben.locator('#me .pname').filter({ hasText: 'Cem' }).waitFor();
  await ben.click('#leaveBtn');
  await ben.locator('#pickList button.pick:has-text("Ben")').waitFor();
  assert.equal(await ben.locator('#pickList button.pick:has-text("Cem")').isDisabled(), false, 'Cem ist wieder frei');
  await ben.click('#pickList button.pick:has-text("Ben")');
  await ben.locator('#me .pname').filter({ hasText: 'Ben' }).waitFor();
  await host.locator('#rosterStatus', { hasText: '2 von 3 da. Fehlen noch: Cem' }).waitFor();
  await shot(host, 'namen-host-lobby');

  // Neu laden: kommt ohne Auswahl direkt wieder rein
  await ben.reload();
  await ben.locator('#me .pname').filter({ hasText: 'Ben' }).waitFor();
  assert.equal(await host.locator('#players .pl').count(), 2);

  // Liste leeren (jeden Namen per × entfernen): wieder freie Eingabe
  for (const n of ['Anna', 'Ben', 'Cem']) {
    await host.click(`.roster-del[aria-label="${n} entfernen"]`);
    await host.locator('.roster-list li', { hasText: n }).waitFor({ state: 'detached' });
  }
  const cem = await newPage({ width: 390, height: 800 });
  await cem.goto(`${base}/play.html?r=${room}`);
  await cem.waitForTimeout(500);
  assert.equal(await cem.locator('#nameRow').isVisible(), true);
  assert.equal(await cem.locator('#pickBox').isHidden(), true);
  await cem.fill('#name', 'Irgendwer');
  await cem.click('#joinForm button[type=submit]');
  await cem.locator('#me .pname').filter({ hasText: 'Irgendwer' }).waitFor();

  assert.deepEqual(problems, []);
});
