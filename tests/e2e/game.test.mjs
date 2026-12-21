// Browser-Test: Host und drei Spieler in echtem Chromium, über denselben Server wie live.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from '../../server.mjs';

const PW = 'e2e-passwort-123';
let srv, browser, base;
const problems = [];

test.before(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', env: { SITE_PASSWORD: PW } });
  base = `http://127.0.0.1:${srv.port}`;
  browser = await chromium.launch();
});
test.after(async () => { await browser?.close(); await srv?.close(); });

async function newPage(viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  await page.goto(base + '/__login');
  await page.fill('input[name=password]', PW);
  await Promise.all([page.waitForURL(base + '/'), page.click('button[type=submit]')]);
  return page;
}

test('ganze Runde: Fragen reihum, Bewertung mit Sound, Abstimmung, Leben weg', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  await host.locator('.qr svg').waitFor();

  // Fragenpool laden (wie eine JSON-Datei)
  await host.fill('#qtext', JSON.stringify({ title: 'Test', questions: [{ q: 'Wie viele Beine hat eine Spinne?', a: '8' }, { q: 'Hauptstadt von Kanada?', a: 'Ottawa' }, { q: 'Wie viele Kontinente gibt es?', a: '7', note: 'je nach Zählung 5–7' }] }));
  await host.click('#qsave');
  await host.locator('#qinfo').filter({ hasText: '3 Fragen' }).waitFor();

  // Einstellungen: 1 Frage pro Spieler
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
  await host.locator('button', { hasText: 'Spiel starten (3 Spieler)' }).click();

  // Reihum: Anna, Ben, Cem
  for (const n of names) {
    await host.locator('.stage h1', { hasText: `${n} ist dran` }).waitFor();
    const q = await host.inputValue('.qinput');
    assert.ok(q.length > 0, 'Frage aus dem Pool vorausgefüllt');
    await host.locator('.solution').waitFor(); // Lösung nur beim Host
    await host.click('text=Frage stellen');
    const p = players[n];
    await p.locator('.question', { hasText: q }).waitFor();
    // Mitspieler sehen die Frage auch
    const other = players[names.find((x) => x !== n)];
    await other.locator('.question', { hasText: q }).waitFor();
    // Antwort ist mündlich: kein Eingabefeld, wer dran ist, wird zum Sprechen aufgefordert
    await p.locator('.hint', { hasText: 'Sag deine Antwort laut' }).waitFor();
    assert.equal(await p.locator('#view input, #view textarea').count(), 0);
    assert.equal(await other.locator('.solution').count(), 0);
    // Host sieht die Lösung schon während der Zeit läuft und kann sofort bewerten
    await host.locator('.solution').waitFor();
    await host.click(n === 'Ben' ? 'button:has-text("Falsch")' : 'button:has-text("Richtig")');
    await other.locator('.reveal h1', { hasText: n === 'Ben' ? 'Falsch' : 'Richtig' }).waitFor();
    await host.locator('.reveal').waitFor();
    await host.keyboard.press(' ');
  }
  const sounds = await players.Anna.evaluate(() => E.sound.log.slice());
  assert.deepEqual(sounds.filter((x) => x === 'right' || x === 'wrong'), ['right', 'wrong', 'right']);
  // Spielerliste beim Host: ein Kreis pro Frage, grün/rot nach Bewertung; Leben als Herzen
  assert.equal(await host.locator('#players .qdot.right').count(), 2);
  assert.equal(await host.locator('#players .qdot.wrong').count(), 1);
  assert.equal(await host.locator('#players .life').count(), 9);

  // Abstimmung: nicht für sich selbst
  for (const n of names) {
    const p = players[n];
    await p.locator('.vote-list').waitFor();
    const buttons = await p.locator('button.vote .who').allTextContents();
    assert.ok(!buttons.includes(n), `${n} kann nicht für sich stimmen`);
  }
  // Gedächtnisstütze: Fragen mit Haken/Kreuz statt Antworttexten
  await players.Anna.locator('button.vote:has-text("Ben") .qlog li.wrong').waitFor();
  assert.equal(await players.Anna.locator('button.vote:has-text("Cem") .qlog li.right').count(), 1);
  await players.Anna.click('button.vote:has-text("Ben")');
  await players.Cem.click('button.vote:has-text("Ben")');
  await players.Ben.click('button.vote:has-text("Anna")');
  // Host stimmt mit: erst mit seiner Stimme ist die Abstimmung vorbei
  await host.locator('.vote-progress', { hasText: '3 von 4' }).waitFor();
  assert.deepEqual(await host.locator('.host-votes button.vote .who').allTextContents(), ['Anna', 'Ben', 'Cem']);
  await host.click('.host-votes button.vote:has-text("Ben")');
  await host.locator('.result h1', { hasText: 'Ben verliert ein Leben' }).waitFor();
  await players.Ben.locator('.result h1', { hasText: 'Du verlierst ein Leben' }).waitFor();
  // verlorenes Herz: zerbricht erst (Animation), danach Umriss
  assert.equal(await players.Ben.locator('#me .life.broken, #me .life.breaking').count(), 1);
  assert.ok((await host.evaluate(() => E.sound.log)).includes('life'));

  // Nächste Runde beginnt wieder bei Anna
  await host.locator('.result').waitFor();
  await host.keyboard.press(' ');
  await host.locator('.stage h1', { hasText: 'Anna ist dran' }).waitFor();
  assert.deepEqual(problems, []);
});

test('Gleichstand führt zur Stichwahl', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  // neuer Kontext = neuer Host-Schlüssel = neuer Raum
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  await host.fill('input[data-key=perPlayer]', '1');
  await host.locator('input[data-key=perPlayer]').dispatchEvent('change');
  await host.locator('body').click({ position: { x: 5, y: 300 } });
  const names = ['Dora', 'Emil', 'Finn', 'Gina'];
  const players = {};
  for (const n of names) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    players[n] = p;
  }
  await host.locator('button', { hasText: 'Spiel starten (4 Spieler)' }).click();
  for (const n of names) {
    await host.locator('.stage h1', { hasText: `${n} ist dran` }).waitFor();
    await host.fill('.qinput', 'Frage für ' + n);
    await host.click('text=Frage stellen');
    await host.click('button:has-text("Richtig")');
    await host.locator('.reveal').waitFor();
    await host.keyboard.press(' ');
  }
  await players.Dora.click('button.vote:has-text("Emil")');
  await players.Emil.click('button.vote:has-text("Dora")');
  await players.Finn.click('button.vote:has-text("Dora")');
  await players.Gina.click('button.vote:has-text("Emil")');
  await host.click('.host-votes button.vote:has-text("Finn")');
  await players.Finn.locator('h1', { hasText: 'Stichwahl' }).waitFor();
  assert.deepEqual((await players.Finn.locator('button.vote .who').allTextContents()).sort(), ['Dora', 'Emil']);
  await host.locator('h1', { hasText: 'Stichwahl' }).waitFor();
  assert.deepEqual((await host.locator('.host-votes button.vote .who').allTextContents()).sort(), ['Dora', 'Emil']);
  await host.click('.host-votes button.vote:has-text("Dora")');
  await host.locator('.host-votes button.vote.chosen', { hasText: 'Dora' }).waitFor();
  assert.deepEqual(problems, []);
});

test('Zuschauer sieht die Abstimmung ohne Knöpfe und stimmt nicht mit', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  await host.fill('input[data-key=perPlayer]', '1');
  await host.locator('input[data-key=perPlayer]').dispatchEvent('change');
  await host.locator('body').click({ position: { x: 5, y: 300 } });
  const join = async (n) => {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    return p;
  };
  const hugo = await join('Hugo');
  const ida = await join('Ida');
  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();
  const zoe = await join('Zoe');
  await zoe.locator('#me .tag', { hasText: 'schaut zu' }).waitFor();
  for (const n of ['Hugo', 'Ida']) {
    await host.locator('.stage h1', { hasText: `${n} ist dran` }).waitFor();
    await host.fill('.qinput', 'Frage für ' + n);
    await host.click('text=Frage stellen');
    await zoe.locator('.question', { hasText: 'Frage für ' + n }).waitFor();
    await host.click('button:has-text("Richtig")');
    await host.locator('.reveal').waitFor();
    await host.keyboard.press(' ');
  }
  await zoe.locator('.hint.watching', { hasText: 'stimmst nicht mit ab' }).waitFor();
  assert.equal(await zoe.locator('button.vote').count(), 0);
  assert.deepEqual((await zoe.locator('.vote.watch .who').allTextContents()).sort(), ['Hugo', 'Ida']);
  assert.equal(await zoe.locator('.vote.watch .qlog li.right').count(), 2);
  await hugo.click('button.vote:has-text("Ida")');
  await zoe.locator('.hint', { hasText: '1 von 3 haben abgestimmt' }).waitFor();
  await ida.click('button.vote:has-text("Hugo")');
  await host.click('.host-votes button.vote:has-text("Ida")');
  await zoe.locator('.result').waitFor();
  assert.deepEqual(problems, []);
});

test('XSS: Namen und Fragen erscheinen als Text, nichts wird ausgeführt', async () => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  const ps = [];
  for (const n of [evil.slice(0, 20), 'Normal']) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').waitFor();
    ps.push(p);
  }
  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();
  await host.locator('.qinput').waitFor();
  await host.fill('.qinput', evil);
  await host.click('text=Frage stellen');
  await ps[1].locator('.question').waitFor();
  assert.equal(await ps[1].textContent('.question'), evil);
  await host.click('button:has-text("Falsch")');
  await ps[1].locator('.reveal .answer').waitFor();
  assert.equal(await ps[1].textContent('.reveal .answer'), evil.slice(0, 20));
  for (const p of [host, ...ps]) {
    assert.equal(await p.evaluate(() => window.__pwned), undefined);
    assert.equal(await p.locator('img').count(), 0);
  }
  assert.deepEqual(problems, []);
});

test('Bedienelemente markieren beim Klicken keinen Text, die Frage schon', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  const sel = (p) => p.evaluate(() => String(window.getSelection()));

  // Klapp-Kopf „Fragenliste“ dreimal anklicken (wie Doppel-/Dreifachklick): nichts markiert
  await host.locator('#qpanel summary').click({ clickCount: 3 });
  assert.equal(await sel(host), '');
  await host.locator('.bigcode').click({ clickCount: 3 });
  assert.equal(await sel(host), '');

  const ps = [];
  for (const n of ['Ida', 'Jo']) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').waitFor();
    ps.push(p);
  }
  await ps[0].locator('#me .pname').click({ clickCount: 3 });
  assert.equal(await sel(ps[0]), '');

  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();
  await host.locator('.qinput').waitFor();
  await host.fill('.qinput', 'Wie heißt die Hauptstadt von Island?');
  await host.click('text=Frage stellen');
  await host.locator('.pl .pname').first().click({ clickCount: 3 });
  assert.equal(await sel(host), '');

  // Die Frage selbst darf man weiter markieren und kopieren
  await ps[0].locator('.question').click({ clickCount: 3 });
  assert.match(await sel(ps[0]), /Hauptstadt von Island/);
  assert.deepEqual(problems, []);
});

test('Show-Effekte: Countdown tickt, Herz zerbricht, Konfetti für den Sieger', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  // 1 Leben, 1 Frage, 5 Sekunden: die Zeit ist sofort in den letzten 5 Sekunden
  for (const [k, v] of [['lives', '1'], ['perPlayer', '1'], ['answerSec', '5']]) {
    await host.fill(`input[data-key=${k}]`, v);
    await host.locator(`input[data-key=${k}]`).dispatchEvent('change');
  }
  await host.locator('body').click({ position: { x: 5, y: 300 } });
  const ps = {};
  for (const n of ['Kai', 'Lea']) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    ps[n] = p;
  }
  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();

  // Kai: Zeit läuft ab, ohne dass bewertet wird
  await host.locator('.qinput').waitFor();
  await host.fill('.qinput', 'Frage für Kai');
  await host.click('text=Frage stellen');
  await host.locator('.timer.urgent.beat').waitFor();
  await ps.Kai.locator('.timer.urgent.beat').waitFor();
  await host.locator('h1', { hasText: 'Zeit ist um' }).waitFor();
  const hostSounds = await host.evaluate(() => E.sound.log.slice());
  assert.ok(hostSounds.filter((x) => x === 'tick').length >= 3, 'Host tickt in den letzten Sekunden: ' + hostSounds);
  assert.ok(hostSounds.includes('timeup'), 'Gong beim Host, wenn die Zeit um ist');
  await ps.Kai.locator('.timer.over').waitFor();
  assert.ok((await ps.Kai.evaluate(() => E.sound.log)).includes('timeup'), 'Gong bei dem, der dran war');
  // Wer nicht dran ist, tickt auf dem Handy nicht mit (sonst klackert der ganze Raum)
  assert.ok(!(await ps.Lea.evaluate(() => E.sound.log)).includes('tick'));
  await host.click('button:has-text("Falsch")');
  await host.locator('.reveal').waitFor();
  await host.keyboard.press(' ');

  await host.locator('.qinput').waitFor();
  await host.fill('.qinput', 'Frage für Lea');
  await host.click('text=Frage stellen');
  await host.click('button:has-text("Richtig")');
  await host.locator('.reveal').waitFor();
  await host.keyboard.press(' ');

  // Abstimmung: Kai fliegt raus, Lea gewinnt
  await ps.Lea.click('button.vote:has-text("Kai")');
  await ps.Kai.click('button.vote:has-text("Lea")');
  await host.click('.host-votes button.vote:has-text("Kai")');
  await host.locator('.over h1', { hasText: 'Lea gewinnt' }).waitFor();
  await ps.Lea.locator('.over h1', { hasText: 'Du gewinnst' }).waitFor();
  // Herz von Kai zerbricht in der Spielerliste und auf seinem Handy
  await host.locator('#players .pl.out .life.breaking').waitFor();
  await ps.Kai.locator('#me .life.breaking').waitFor();
  // Konfetti auf allen Bildschirmen, das Canvas fängt keine Klicks ab und verschwindet wieder
  for (const p of [host, ps.Lea, ps.Kai]) {
    assert.ok((await p.evaluate(() => E.fx.log)).includes('confetti'));
  }
  const cv = host.locator('canvas.confetti');
  await cv.waitFor();
  assert.equal(await cv.evaluate((n) => getComputedStyle(n).pointerEvents), 'none');
  // Probeklick prüft, dass der Knopf trotz Konfetti darüber klickbar ist
  await host.click('button:has-text("Neues Spiel")', { trial: true });
  await cv.waitFor({ state: 'detached', timeout: 8000 });
  // nach dem Zerbrechen bleibt ein verlorenes Herz als Umriss (beim nächsten Neuzeichnen)
  await ps.Lea.reload();
  await host.locator('#players .pl.out .life.broken').waitFor();
  assert.equal(await host.locator('#players .life.breaking').count(), 0);
  assert.deepEqual(problems, []);
});

test('Ergebnis der Runde: Herz des Verlierers zerbricht, Neuzeichnen startet die Animation nicht neu', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  await host.fill('input[data-key=perPlayer]', '1');
  await host.locator('input[data-key=perPlayer]').dispatchEvent('change');
  await host.locator('body').click({ position: { x: 5, y: 300 } });
  const ps = {};
  for (const n of ['Mo', 'Nia', 'Ole']) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    ps[n] = p;
  }
  await host.locator('button', { hasText: 'Spiel starten (3 Spieler)' }).click();
  for (const n of ['Mo', 'Nia', 'Ole']) {
    await host.locator('.qinput').waitFor();
    await host.fill('.qinput', 'Frage für ' + n);
    await host.click('text=Frage stellen');
    await host.click('button:has-text("Richtig")');
    await host.locator('.reveal').waitFor();
    await host.keyboard.press(' ');
  }
  await ps.Mo.click('button.vote:has-text("Nia")');
  await ps.Ole.click('button.vote:has-text("Nia")');
  await ps.Nia.click('button.vote:has-text("Mo")');
  await host.click('.host-votes button.vote:has-text("Nia")');
  await host.locator('.result .tally li.loser .lostheart.breaking').waitFor();
  await ps.Nia.locator('.bigheart .lostheart.big').waitFor();
  assert.equal(await ps.Mo.locator('.bigheart').count(), 0, 'nur wer verliert, sieht das große Herz');
  await ps.Mo.locator('.tally li.loser .lostheart').waitFor();
  // Ein Spieler lädt neu (Host zeichnet alles neu): Animation läuft an der alten Stelle weiter
  await host.waitForTimeout(600);
  await ps.Ole.reload();
  await host.locator('.pl:has-text("Ole") .dot').waitFor();
  const delay = await host.locator('.result .lostheart').evaluate((n) => parseFloat(n.style.getPropertyValue('--fx-delay')));
  assert.ok(delay <= -500, 'Animation setzt fort statt neu zu starten: ' + delay);
  assert.ok((await host.evaluate(() => E.sound.log)).includes('life'));
  assert.deepEqual(problems, []);
});

test('Joker „Frage tauschen“: Spieler tauscht am Handy, Host bekommt neue Frage, Zeit von vorn', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  await host.evaluate(() => { const t = document.querySelector('#qeditToggle'); if (!t.hidden) t.click(); });
  await host.fill('#qtext', 'Erste Frage? | 1\nZweite Frage? | 2\nDritte Frage? | 3\nVierte Frage? | 4');
  await host.click('#qsave');
  await host.locator('#qinfo').filter({ hasText: '4 Fragen' }).waitFor();
  const players = {};
  for (const n of ['Jana', 'Kai']) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    players[n] = p;
  }
  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();
  await host.locator('.stage h1', { hasText: 'Jana ist dran' }).waitFor();
  const q1 = await host.inputValue('.qinput');
  await host.click('text=Frage stellen');
  const jana = players.Jana;
  await jana.locator('.question', { hasText: q1 }).waitFor();
  await jana.locator('#me .joker-tag', { hasText: 'Joker frei' }).waitFor();
  // Nur wer dran ist, sieht den Knopf
  assert.equal(await players.Kai.locator('button.joker').count(), 0);
  // Zweimal tippen (Schutz vor Versehen)
  await jana.click('button.joker');
  await jana.locator('button.joker.armed').waitFor();
  await jana.click('button.joker');
  await host.locator('.joker-note', { hasText: 'Jana tauscht die Frage' }).waitFor();
  await players.Kai.locator('.joker-note', { hasText: 'Jana tauscht' }).waitFor();
  const q2 = await host.inputValue('.qinput');
  assert.ok(q2 && q2 !== q1, 'neue Zufallsfrage vorausgefüllt');
  assert.ok((await players.Kai.evaluate(() => E.sound.log)).includes('joker'));
  await host.click('text=Frage stellen');
  await jana.locator('.question', { hasText: q2 }).waitFor();
  await jana.locator('#me .tag.used', { hasText: 'Joker weg' }).waitFor();
  assert.equal(await jana.locator('button.joker').count(), 0, 'Joker nur einmal');
  const t = Number(await jana.locator('.timer').textContent());
  assert.ok(t >= 18, 'Zeit läuft von vorn: ' + t);
  // Host: Jana hat keinen Joker mehr, Bewertung normal
  await host.locator('.hint', { hasText: 'Jana hat den Joker schon benutzt' }).waitFor();
  await host.click('button:has-text("Richtig")');
  await host.locator('.reveal').waitFor();
  await host.keyboard.press(' ');
  // Kai ruft „Joker!“, der Host löst ihn für ihn aus
  await host.locator('.stage h1', { hasText: 'Kai ist dran' }).waitFor();
  await host.click('text=Frage stellen');
  await host.click('button.joker');
  await host.locator('.joker-note', { hasText: 'Kai tauscht die Frage' }).waitFor();
  assert.deepEqual(problems, []);
});

test('Wiederbeitritt: Neuladen, zweiter Tab und neues Gerät landen auf demselben Platz', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  const players = {};
  for (const n of ['Anna', 'Ben']) {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    players[n] = p;
  }
  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();
  await host.locator('.stage h1', { hasText: 'Anna ist dran' }).waitFor();
  await host.fill('.qinput', 'Wie viele Beine hat ein Käfer?');
  await host.click('text=Frage stellen');
  const { Anna: anna, Ben: ben } = players;
  await anna.locator('.question', { hasText: 'Käfer' }).waitFor();

  // Spieler lädt neu: ohne Formular direkt zurück, mitten in der Frage
  await anna.reload();
  await anna.locator('.question', { hasText: 'Käfer' }).waitFor();
  await anna.locator('.hint', { hasText: 'Sag deine Antwort laut' }).waitFor();
  assert.equal(await anna.locator('#me .life').count(), 3);
  assert.ok(await anna.locator('#joinForm').isHidden());

  // Host lädt neu: gleicher Raum, kann weiter bewerten
  await host.reload();
  await host.locator('#room').filter({ hasText: room }).waitFor();
  await host.click('button:has-text("Richtig")');
  await anna.locator('.reveal h1', { hasText: 'Richtig' }).waitFor();

  // Zweiter Tab: der erste ruht mit Hinweis, statt sich mit dem zweiten ewig abzuwechseln
  const tab2 = await anna.context().newPage();
  await tab2.goto(`${base}/play.html?r=${room}`);
  await tab2.locator('.reveal h1', { hasText: 'Richtig' }).waitFor();
  await anna.locator('#replaced').waitFor();
  await anna.waitForTimeout(1500);
  assert.equal(await tab2.locator('#replaced').count(), 0);
  await anna.click('#replaced button');
  await tab2.locator('#replaced').waitFor();
  await anna.locator('.reveal h1', { hasText: 'Richtig' }).waitFor();
  await tab2.close();

  // Neues Gerät (anderer Browser, Speicher leer): gleicher Name übernimmt Bens Platz
  await ben.context().close();
  await host.locator('#players li.offline', { hasText: 'Ben' }).waitFor();
  // Im laufenden Spiel erst nach Freigabe durch den Host
  await host.click('#players li.offline button:has-text("frei")');
  await host.locator('#players li.offline .tag', { hasText: 'frei' }).waitFor();
  const ben2 = await newPage({ width: 390, height: 800 });
  await ben2.goto(`${base}/play.html?r=${room}`);
  await ben2.fill('#name', 'Ben');
  await ben2.click('#joinForm button[type=submit]');
  await ben2.locator('#me .pname').filter({ hasText: 'Ben' }).waitFor();
  assert.equal(await ben2.locator('#me .tag', { hasText: 'schaut zu' }).count(), 0);
  await host.keyboard.press(' ');
  await ben2.locator('.stage-head h1', { hasText: 'Gleich bist du dran' }).waitFor();
  assert.deepEqual(problems, []);
});

test('Reaktionen: Zuschauer schickt Emojis, sie steigen beim Host auf; Host kann sie abschalten', async () => {
  const host = await newPage();
  await host.goto(base + '/host.html');
  await host.locator('#room').filter({ hasText: /Raum [A-Z]{4}/ }).waitFor();
  const room = (await host.textContent('#room')).replace('Raum ', '').trim();
  const join = async (n) => {
    const p = await newPage({ width: 390, height: 800 });
    await p.goto(`${base}/play.html?r=${room}`);
    await p.fill('#name', n);
    await p.click('#joinForm button[type=submit]');
    await p.locator('#me .pname').filter({ hasText: n }).waitFor();
    return p;
  };
  const jan = await join('Jan');
  await join('Kim');
  // in der Lobby: keine Leiste
  assert.equal(await jan.locator('#reacts').isVisible(), false);
  await host.locator('button', { hasText: 'Spiel starten (2 Spieler)' }).click();
  await host.locator('.stage h1', { hasText: 'Jan ist dran' }).waitFor();
  // Mitspieler bekommen keine Leiste, Zuschauer schon
  assert.equal(await jan.locator('#reacts').isVisible(), false);
  const zoe = await join('Zoe <b>');
  await zoe.locator('#reacts button.react').first().waitFor();
  assert.equal(await zoe.locator('#reacts button.react').count(), 6);
  await zoe.click('#reacts button.react:has-text("😂")');
  const fly = host.locator('.react-fly').first();
  await fly.waitFor();
  assert.equal(await fly.locator('.emo').textContent(), '😂');
  assert.equal(await fly.locator('.by').textContent(), 'Zoe <b>', 'Name als Text, nicht als HTML');
  assert.equal(await host.locator('.react-fly b').count(), 0);
  // die Ebene fängt keine Klicks ab: Host kann weiter bedienen
  assert.equal(await host.locator('#reactLayer').evaluate((n) => getComputedStyle(n).pointerEvents), 'none');
  // Dauertippen kommt gebremst an (Handy fängt Doppeltippen ab, den Rest bremst der Server, siehe Unit-Test)
  await zoe.waitForTimeout(400);
  for (let i = 0; i < 20; i++) await zoe.click('#reacts button.react:has-text("🔥")', { delay: 0, force: true });
  await host.waitForTimeout(400);
  const n = await host.evaluate(() => E.fx.log.filter((x) => x === 'react').length);
  assert.ok(n >= 2 && n <= 6, `gebremst angekommen: ${n}`);
  // verschwindet wieder
  await host.locator('.react-fly').first().waitFor({ state: 'detached', timeout: 8000 });
  // Host schaltet ab: Leiste verschwindet auf dem Handy
  await host.click('#reactToggle');
  await host.locator('#reactToggle', { hasText: 'Reaktionen aus' }).waitFor();
  await zoe.locator('#reacts').waitFor({ state: 'hidden' });
  await host.click('#reactToggle');
  await zoe.locator('#reacts').waitFor({ state: 'visible' });
  assert.deepEqual(problems, []);
});
