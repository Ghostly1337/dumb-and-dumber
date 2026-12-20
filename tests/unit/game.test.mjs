import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, cleanText } from '../../lib/game.mjs';

function setup(names = ['A', 'B', 'C'], settings = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const g = createGame({ now: clock.now });
  names.forEach((n) => assert.ok(g.join(n, n).ok));
  if (Object.keys(settings).length) assert.ok(g.hostAction({ op: 'settings', settings }).ok);
  return { g, clock };
}
const view = (g, id) => g.viewFor(id ? 'player' : 'host', id);
// Eine Frage komplett durchspielen
function play(g, ok = true) {
  const v = view(g);
  assert.equal(v.phase, 'turn');
  assert.ok(g.hostAction({ op: 'ask', question: 'Frage?' }).ok);
  assert.ok(g.hostAction({ op: 'judge', ok }).ok);
  assert.ok(g.hostAction({ op: 'next' }).ok);
  return v.turnPlayer;
}

test('Reihenfolge ist A B C A B C, nicht A A B B C C', () => {
  const { g } = setup(['A', 'B', 'C'], { perPlayer: 2 });
  assert.ok(g.hostAction({ op: 'start' }).ok);
  const order = [];
  for (let i = 0; i < 6; i++) order.push(play(g));
  assert.deepEqual(order, ['A', 'B', 'C', 'A', 'B', 'C']);
  assert.equal(view(g).phase, 'vote');
});

test('Start braucht mindestens zwei Spieler', () => {
  const { g } = setup(['A']);
  assert.ok(g.hostAction({ op: 'start' }).error);
});

test('Standard: 3 Leben, 20 Sekunden', () => {
  const { g } = setup();
  assert.equal(view(g).settings.lives, 3);
  assert.equal(view(g).settings.answerSec, 20);
});

test('Antworten sind mündlich: Spieler können nichts eintippen, Host bewertet sofort oder nach Ablauf', () => {
  const { g, clock } = setup();
  g.hostAction({ op: 'start' });
  g.hostAction({ op: 'ask', question: 'Wie heißt du?' });
  assert.ok(g.playerAction('A', { op: 'answer', text: 'A' }).error);
  // Host darf schon während der Zeit bewerten
  assert.ok(g.hostAction({ op: 'judge', ok: false }).ok);
  assert.equal(view(g, 'B').phase, 'reveal');
  assert.equal(view(g, 'B').current.verdict, 'wrong');
  assert.equal(view(g, 'B').event.kind, 'wrong');
  assert.equal(view(g).current.answer, undefined);
  g.hostAction({ op: 'next' });
  g.hostAction({ op: 'ask', question: 'Und du?' });
  clock.advance(20_001);
  assert.ok(g.tick());
  const v = view(g);
  assert.equal(v.phase, 'judge');
  assert.equal(v.current.timeUp, true);
  assert.ok(g.hostAction({ op: 'judge', ok: true }).ok);
  assert.equal(view(g).phase, 'reveal');
});

test('Abstimmung: nicht für sich selbst, meiste Stimmen = ein Leben weg', () => {
  const { g } = setup(['A', 'B', 'C'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 3; i++) play(g);
  assert.ok(g.playerAction('A', { op: 'vote', target: 'A' }).error);
  assert.ok(g.playerAction('A', { op: 'vote', target: 'C' }).ok);
  assert.ok(g.playerAction('B', { op: 'vote', target: 'C' }).ok);
  assert.ok(g.playerAction('C', { op: 'vote', target: 'A' }).ok);
  assert.equal(view(g).phase, 'vote'); // der Host fehlt noch
  assert.ok(g.hostAction({ op: 'vote', target: 'C' }).ok); // alle haben gestimmt → Ende
  const v = view(g);
  assert.equal(v.phase, 'result');
  assert.deepEqual(v.result.losers, ['C']);
  assert.equal(v.players.find((p) => p.id === 'C').lives, 2);
  assert.equal(v.event.kind, 'life');
});

test('Stimmen sind geheim: Spieler sehen nur die eigene', () => {
  const { g } = setup(['A', 'B', 'C'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 3; i++) play(g);
  g.playerAction('A', { op: 'vote', target: 'C' });
  assert.equal(view(g, 'A').myVote, 'C');
  assert.equal(view(g, 'B').myVote, null);
  assert.ok(!JSON.stringify(view(g, 'B')).includes('"C"]')); // keine Zuordnung Wähler → Ziel
  assert.equal(view(g, 'B').voters, 1);
  assert.equal(view(g, 'B').voterCount, 4); // drei Spieler + Host
});

test('Host stimmt mit: Stimme zählt, ist änderbar und bleibt geheim', () => {
  const { g } = setup(['A', 'B', 'C'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 3; i++) play(g);
  assert.ok(g.hostAction({ op: 'vote', target: 'nobody' }).error);
  assert.ok(g.hostAction({ op: 'vote', target: 'A' }).ok);
  assert.ok(g.hostAction({ op: 'vote', target: 'C' }).ok); // umentschieden
  assert.equal(view(g).myVote, 'C');
  assert.equal(view(g).voters, 1);
  assert.equal(view(g, 'A').myVote, null);
  assert.ok(!JSON.stringify(view(g, 'A')).includes('#host'));
  // Spieler: A 2, C 1. Mit der Host-Stimme für C: Gleichstand A/C → Stichwahl
  g.playerAction('A', { op: 'vote', target: 'C' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.playerAction('C', { op: 'vote', target: 'A' });
  let v = view(g);
  assert.equal(v.phase, 'vote');
  assert.deepEqual([...v.runoff].sort(), ['A', 'C']);
  assert.equal(v.myVote, null); // neue Abstimmung, neue Stimme
  // Stichwahl: Host stimmt wieder mit, Abstimmung endet erst mit seiner Stimme
  g.playerAction('A', { op: 'vote', target: 'C' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.playerAction('C', { op: 'vote', target: 'A' });
  assert.equal(view(g).phase, 'vote');
  assert.ok(g.hostAction({ op: 'vote', target: 'B' }).error); // B steht nicht zur Wahl
  g.hostAction({ op: 'vote', target: 'C' });
  v = view(g);
  assert.equal(v.phase, 'result');
  assert.deepEqual([...v.result.losers].sort(), ['A', 'C']); // erneuter Gleichstand → beide verlieren
});

test('Host kann nicht für Ausgeschiedene oder außerhalb der Stichwahl stimmen', () => {
  const { g } = setup(['A', 'B', 'C', 'D'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 4; i++) play(g);
  for (const [a, b] of [['A', 'B'], ['B', 'A'], ['C', 'A'], ['D', 'B']]) g.playerAction(a, { op: 'vote', target: b });
  g.hostAction({ op: 'closeVote' });
  assert.deepEqual([...view(g).runoff].sort(), ['A', 'B']);
  assert.ok(g.hostAction({ op: 'vote', target: 'C' }).error);
  g.hostAction({ op: 'kick', id: 'D' });
  assert.ok(g.hostAction({ op: 'vote', target: 'D' }).error);
});

test('Gleichstand → Stichwahl zwischen den Gleichplatzierten', () => {
  const { g } = setup(['A', 'B', 'C', 'D'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 4; i++) play(g);
  g.playerAction('A', { op: 'vote', target: 'B' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.playerAction('C', { op: 'vote', target: 'A' });
  g.playerAction('D', { op: 'vote', target: 'B' });
  g.hostAction({ op: 'vote', target: 'C' });
  let v = view(g);
  assert.equal(v.phase, 'vote');
  assert.deepEqual([...v.runoff].sort(), ['A', 'B']);
  assert.equal(v.event.kind, 'tie');
  assert.equal(v.voters, 0);
  assert.ok(g.playerAction('C', { op: 'vote', target: 'D' }).error); // D steht nicht zur Wahl
  g.playerAction('A', { op: 'vote', target: 'B' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.playerAction('C', { op: 'vote', target: 'B' });
  g.playerAction('D', { op: 'vote', target: 'B' });
  g.hostAction({ op: 'vote', target: 'A' });
  v = view(g);
  assert.equal(v.phase, 'result');
  assert.deepEqual(v.result.losers, ['B']);
  assert.equal(v.result.runoff, true);
});

test('erneuter Gleichstand in der Stichwahl: alle Gleichplatzierten verlieren ein Leben', () => {
  const { g } = setup(['A', 'B', 'C', 'D'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 4; i++) play(g);
  for (const [a, b] of [['A', 'B'], ['B', 'A'], ['C', 'A'], ['D', 'B']]) g.playerAction(a, { op: 'vote', target: b });
  g.hostAction({ op: 'vote', target: 'C' });
  for (const [a, b] of [['A', 'B'], ['B', 'A'], ['C', 'A'], ['D', 'B']]) g.playerAction(a, { op: 'vote', target: b });
  g.hostAction({ op: 'closeVote' }); // Host enthält sich
  const v = view(g);
  assert.equal(v.phase, 'result');
  assert.deepEqual([...v.result.losers].sort(), ['A', 'B']);
});

test('Abstimmungszeit läuft ab → Auswertung; niemand gestimmt → keiner verliert', () => {
  const { g, clock } = setup(['A', 'B'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  play(g); play(g);
  clock.advance(46_000);
  assert.ok(g.tick());
  const v = view(g);
  assert.equal(v.phase, 'result');
  assert.deepEqual(v.result.losers, []);
});

test('0 Leben = raus, letzter Übriger gewinnt', () => {
  const { g } = setup(['A', 'B', 'C'], { lives: 1, perPlayer: 1 });
  g.hostAction({ op: 'start' });
  for (let i = 0; i < 3; i++) play(g);
  for (const [a, b] of [['A', 'C'], ['B', 'C'], ['C', 'A']]) g.playerAction(a, { op: 'vote', target: b });
  g.hostAction({ op: 'vote', target: 'C' });
  let v = view(g);
  assert.ok(v.players.find((p) => p.id === 'C').out);
  assert.ok(g.hostAction({ op: 'nextRound' }).ok);
  // Runde 2: nur noch A und B, C wird übersprungen
  assert.equal(play(g), 'A');
  assert.equal(play(g), 'B');
  g.playerAction('A', { op: 'vote', target: 'B' });
  assert.ok(g.playerAction('C', { op: 'vote', target: 'C' }).error); // raus: stimmt mit, aber nicht für Ausgeschiedene
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.hostAction({ op: 'closeVote' });
  // Gleichstand A/B → Stichwahl, wieder gleich → beide raus → keiner übrig
  g.playerAction('A', { op: 'vote', target: 'B' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.hostAction({ op: 'closeVote' });
  v = view(g);
  assert.equal(v.phase, 'over');
  assert.equal(v.winner, null);
});

test('Gewinner, wenn einer übrig bleibt', () => {
  const { g } = setup(['A', 'B'], { lives: 1, perPlayer: 1 });
  g.hostAction({ op: 'start' });
  play(g); play(g);
  g.playerAction('A', { op: 'vote', target: 'B' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.hostAction({ op: 'closeVote' });
  // Stichwahl: B stimmt nicht, Host beendet
  g.playerAction('A', { op: 'vote', target: 'B' });
  g.hostAction({ op: 'closeVote' });
  const v = view(g);
  assert.equal(v.phase, 'over');
  assert.equal(v.winner, 'A');
  assert.equal(v.event.kind, 'over');
});

test('wer nach dem Start kommt, schaut zu; neues Spiel nimmt ihn mit', () => {
  const { g } = setup(['A', 'B']);
  g.hostAction({ op: 'start' });
  g.join('Z', 'Zuspät');
  assert.ok(view(g).players.find((p) => p.id === 'Z').spectator);
  g.hostAction({ op: 'reset' });
  assert.equal(view(g).phase, 'lobby');
  assert.ok(!view(g).players.find((p) => p.id === 'Z').spectator);
});

test('Zuschauer sehen die Abstimmung, stimmen aber nicht mit; Ausgeschiedene stimmen weiter mit', () => {
  const { g } = setup(['A', 'B', 'C'], { lives: 1, perPlayer: 1 });
  g.hostAction({ op: 'start' });
  g.join('Z', 'Zuspät');
  for (let i = 0; i < 3; i++) play(g);
  // Zuschauer sieht die Abstimmung und die Fragen, aber keine fremden Stimmen
  g.playerAction('A', { op: 'vote', target: 'B' });
  const vz = view(g, 'Z');
  assert.equal(vz.phase, 'vote');
  assert.equal(vz.history.length, 3);
  assert.equal(vz.myVote, null);
  assert.equal(vz.voterCount, 4); // drei Lebende + Host, ohne Zuschauer
  assert.equal(JSON.stringify(vz).includes('"votes"'), false);
  assert.ok(g.playerAction('Z', { op: 'vote', target: 'A' }).error);
  // Abstimmung endet, ohne auf den Zuschauer zu warten
  g.playerAction('B', { op: 'vote', target: 'C' });
  g.playerAction('C', { op: 'vote', target: 'B' });
  g.hostAction({ op: 'vote', target: 'C' });
  // Gleichstand B/C → Stichwahl
  assert.ok(view(g).runoff);
  g.playerAction('A', { op: 'vote', target: 'C' });
  g.playerAction('B', { op: 'vote', target: 'C' });
  g.playerAction('C', { op: 'vote', target: 'B' });
  g.hostAction({ op: 'vote', target: 'C' });
  const v = view(g);
  assert.equal(v.phase, 'result');
  assert.ok(v.players.find((p) => p.id === 'C').out);
  assert.ok(!v.result.tally.some(([id]) => id === 'Z'));
  // Runde 2: C ist raus, stimmt aber weiter mit (nicht für sich, nicht für Ausgeschiedene); Zuschauer nicht
  g.hostAction({ op: 'nextRound' });
  play(g); play(g);
  assert.equal(view(g, 'C').phase, 'vote');
  assert.equal(view(g).voterCount, 4); // A, B, C (raus) + Host
  assert.ok(g.playerAction('Z', { op: 'vote', target: 'A' }).error);
  assert.ok(g.playerAction('C', { op: 'vote', target: 'C' }).error);
  assert.ok(!g.playerAction('C', { op: 'vote', target: 'A' }).error);
  assert.equal(view(g).voters, 1);
  // Ausgeschiedene, die offline gehen, halten die Abstimmung nicht auf
  g.playerAction('A', { op: 'vote', target: 'B' });
  g.playerAction('B', { op: 'vote', target: 'A' });
  g.setOnline('C', false);
  assert.equal(view(g).phase, 'vote'); // Host fehlt noch
  assert.equal(view(g).voterCount, 3);
});

test('Namen: eindeutig, gekürzt, ohne Steuerzeichen', () => {
  const { g } = setup(['A']);
  assert.ok(g.join('X', 'a').error);
  assert.ok(g.join('Y', '   ').error);
  assert.equal(cleanText('a‮b\n\tc' + 'x'.repeat(50), 20).length, 20);
  assert.equal(cleanText('  Hallo   Welt ', 50), 'Hallo Welt');
});

test('Spieler entfernen während seiner Frage: Spiel läuft weiter', () => {
  const { g } = setup(['A', 'B', 'C'], { perPlayer: 1 });
  g.hostAction({ op: 'start' });
  g.hostAction({ op: 'ask', question: 'Q' });
  assert.ok(g.hostAction({ op: 'kick', id: 'A' }).ok);
  assert.equal(view(g).phase, 'reveal');
  g.hostAction({ op: 'next' });
  assert.equal(view(g).turnPlayer, 'B');
});

test('unbekannte Aktionen werden abgelehnt', () => {
  const { g } = setup();
  assert.ok(g.hostAction({ op: '__proto__' }).error);
  assert.ok(g.hostAction({ op: 'toString' }).error);
  assert.ok(g.playerAction('A', { op: 'start' }).error);
});

test('in der Lobby entfernte Spieler kommen nicht wieder rein', () => {
  const { g } = setup(['A', 'B']);
  assert.ok(g.hostAction({ op: 'kick', id: 'B' }).ok);
  assert.match(g.join('B', 'B2').error, /entfernt/);
  assert.equal(view(g).players.length, 1);
});

test('Joker „Frage tauschen“: einmal pro Spiel, neue Frage mit voller Zeit', () => {
  const { g, clock } = setup(['A', 'B', 'C'], { perPlayer: 2 });
  g.hostAction({ op: 'start' });
  g.hostAction({ op: 'ask', question: 'Alte Frage?' });
  // nur wer dran ist, und nur bei laufender Frage
  assert.ok(g.playerAction('B', { op: 'swap' }).error);
  clock.advance(15_000);
  assert.ok(g.playerAction('A', { op: 'swap' }).ok);
  let v = view(g, 'B');
  assert.equal(v.phase, 'turn');
  assert.equal(v.turnPlayer, 'A');
  assert.equal(v.turnNo, 1);
  assert.equal(v.event.kind, 'joker');
  assert.equal(v.swapped.playerId, 'A');
  assert.equal(v.players.find((p) => p.id === 'A').joker, false);
  assert.equal(v.players.find((p) => p.id === 'B').joker, true);
  assert.equal(v.history.length, 0, 'getauschte Frage zählt nicht');
  // neue Frage: Zeit beginnt von vorn
  g.hostAction({ op: 'ask', question: 'Neue Frage?' });
  v = view(g);
  assert.equal(v.current.question, 'Neue Frage?');
  assert.equal(v.deadline, clock.now() + 20_000);
  assert.equal(v.swapped, null);
  // zweites Mal geht nicht, auch nicht über den Host
  assert.ok(g.playerAction('A', { op: 'swap' }).error);
  assert.ok(g.hostAction({ op: 'swap' }).error);
  g.hostAction({ op: 'judge', ok: true });
  assert.ok(g.playerAction('A', { op: 'swap' }).error, 'nach der Bewertung kein Joker mehr');
  g.hostAction({ op: 'next' });
  // Host zieht den Joker für B (B ruft „Joker!“), auch nach Ablauf der Zeit
  g.hostAction({ op: 'ask', question: 'Frage für B?' });
  clock.advance(20_001);
  g.tick();
  assert.equal(view(g).phase, 'judge');
  assert.ok(g.playerAction('B', { op: 'swap' }).error, 'Spieler selbst nur, solange die Zeit läuft');
  assert.ok(g.hostAction({ op: 'swap' }).ok);
  assert.equal(view(g).phase, 'turn');
  assert.equal(view(g).turnPlayer, 'B');
  assert.equal(view(g).swapped.n, 2);
  // Joker gilt für das ganze Spiel, nicht pro Runde; neues Spiel gibt ihn zurück
  g.hostAction({ op: 'next' });
  assert.equal(view(g).swapped, null);
  g.hostAction({ op: 'reset' });
  assert.ok(view(g).players.every((p) => p.joker));
});

test('Joker: Spieler A kann ihn nicht für B auslösen, Zuschauer haben keinen Zug', () => {
  const { g } = setup(['A', 'B']);
  g.hostAction({ op: 'start' });
  g.join('Z', 'Zuschauer');
  g.hostAction({ op: 'ask', question: 'F?' });
  assert.ok(g.playerAction('Z', { op: 'swap' }).error);
  assert.ok(g.playerAction('B', { op: 'swap' }).error);
  assert.equal(view(g).phase, 'answer');
});
