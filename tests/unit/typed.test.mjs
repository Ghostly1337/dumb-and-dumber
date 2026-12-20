// Modus „Alle tippen“: alle bekommen dieselbe Frage und tippen ihre Antwort.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../../lib/game.mjs';

function setup(names = ['A', 'B', 'C'], settings = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const g = createGame({ now: clock.now });
  names.forEach((n) => assert.ok(g.join(n, n).ok));
  assert.ok(g.hostAction({ op: 'settings', settings: { mode: 'typed', ...settings } }).ok);
  return { g, clock };
}
const view = (g, id) => g.viewFor(id ? 'player' : 'host', id);
const ok = (r) => { assert.ok(r.ok, r.error); return r; };

test('Standard bleibt der mündliche Modus, unbekannte Modi werden ignoriert', () => {
  const g = createGame();
  assert.equal(g.viewFor('host').settings.mode, 'oral');
  ok(g.hostAction({ op: 'settings', settings: { mode: 'quatsch' } }));
  assert.equal(g.viewFor('host').settings.mode, 'oral');
});

test('Eine Frage für alle: perPlayer Fragen pro Runde, alle antworten, danach Abstimmung', () => {
  const { g } = setup(['A', 'B', 'C'], { perPlayer: 2 });
  ok(g.hostAction({ op: 'start' }));
  for (let q = 1; q <= 2; q++) {
    const v = view(g);
    assert.equal(v.phase, 'turn');
    assert.equal(v.turnPlayer, null);
    assert.equal(v.turnNo, q);
    assert.equal(v.turnCount, 2);
    ok(g.hostAction({ op: 'ask', question: 'Frage ' + q }));
    ['A', 'B', 'C'].forEach((id) => ok(g.playerAction(id, { op: 'answer', text: 'Antwort ' + id })));
    assert.equal(view(g).phase, 'judge', 'alle haben abgegeben: nicht auf die Zeit warten');
    ok(g.hostAction({ op: 'mark', id: 'A', ok: true }));
    ok(g.hostAction({ op: 'mark', ids: ['B', 'C'], ok: false }));
    ok(g.hostAction({ op: 'reveal' }));
    assert.equal(view(g, 'A').event.kind, 'reveal');
    assert.equal(view(g, 'A').revealSound, 'right');
    assert.equal(view(g, 'B').revealSound, 'wrong');
    ok(g.hostAction({ op: 'next' }));
  }
  const v = view(g, 'A');
  assert.equal(v.phase, 'vote');
  // Abstimmung zeigt Frage, Antwort und Bewertung jedes Spielers
  const ofB = v.history.filter((h) => h.playerId === 'B');
  assert.deepEqual(ofB.map((h) => [h.question, h.answer, h.verdict]), [['Frage 1', 'Antwort B', 'wrong'], ['Frage 2', 'Antwort B', 'wrong']]);
  assert.equal(v.players.find((p) => p.id === 'A').right, 2);
  // Leben gehen weiter nur über die Abstimmung
  ok(g.playerAction('A', { op: 'vote', target: 'B' }));
  ok(g.playerAction('B', { op: 'vote', target: 'C' }));
  ok(g.playerAction('C', { op: 'vote', target: 'B' }));
  ok(g.hostAction({ op: 'vote', target: 'B' }));
  assert.equal(view(g).phase, 'result');
  assert.equal(view(g).players.find((p) => p.id === 'B').lives, 2);
});

test('Fremde Antworten bleiben geheim, bis aufgelöst wird', () => {
  const { g } = setup();
  ok(g.hostAction({ op: 'start' }));
  ok(g.hostAction({ op: 'ask', question: 'Hauptstadt von Frankreich?' }));
  ok(g.playerAction('A', { op: 'answer', text: 'Paris' }));
  const leak = (v) => JSON.stringify(v).includes('Paris');
  assert.ok(!leak(view(g, 'B')), 'B sieht As Antwort nicht');
  assert.ok(!leak(view(g)), 'Host sieht Texte erst nach der Abgabe');
  const b = view(g, 'B').current.answers;
  assert.equal(b.find((x) => x.playerId === 'A').done, true);
  assert.equal(b.find((x) => x.playerId === 'B').done, false);
  assert.ok(leak(view(g, 'A')), 'eigene Antwort sieht man');
  ok(g.hostAction({ op: 'endAnswers' }));
  assert.equal(view(g).phase, 'judge');
  assert.ok(leak(view(g)), 'Host bewertet: sieht alle Antworten');
  assert.ok(!leak(view(g, 'B')), 'Spieler sehen sie erst bei der Auflösung');
  // keine Bewertungen vorab an Spieler
  assert.ok(view(g, 'A').current.answers.every((x) => x.verdict === null));
  ok(g.hostAction({ op: 'mark', id: 'A', ok: true }));
  assert.ok(view(g, 'A').current.answers.every((x) => x.verdict === null));
  ok(g.hostAction({ op: 'reveal' }));
  assert.ok(leak(view(g, 'B')));
});

test('Keine Antwort = falsch, Auflösen erst wenn alles bewertet ist', () => {
  const { g, clock } = setup();
  ok(g.hostAction({ op: 'start' }));
  ok(g.hostAction({ op: 'ask', question: 'Q' }));
  ok(g.playerAction('A', { op: 'answer', text: 'x' }));
  assert.ok(g.playerAction('A', { op: 'answer', text: 'y' }).error, 'Antwort ist fest');
  assert.ok(g.playerAction('B', { op: 'answer', text: '   ' }).error, 'leer geht nicht');
  clock.advance(20_001);
  assert.ok(g.tick());
  const v = view(g);
  assert.equal(v.phase, 'judge');
  assert.deepEqual(v.current.answers.map((x) => [x.playerId, x.text, x.verdict]), [['A', 'x', null], ['B', '', 'wrong'], ['C', '', 'wrong']]);
  assert.ok(g.hostAction({ op: 'reveal' }).error);
  assert.ok(g.playerAction('B', { op: 'answer', text: 'zu spät' }).error);
  ok(g.hostAction({ op: 'mark', id: 'A', ok: false }));
  ok(g.hostAction({ op: 'mark', id: 'A', ok: true }));
  ok(g.hostAction({ op: 'reveal' }));
  assert.equal(view(g, 'B').history.find((h) => h.playerId === 'B').answer, '');
});

test('Offline-Spieler halten die Abgabe nicht auf, Gekickte fallen raus', () => {
  const { g } = setup(['A', 'B', 'C', 'D']);
  ok(g.hostAction({ op: 'start' }));
  ok(g.hostAction({ op: 'ask', question: 'Q' }));
  g.setOnline('D', false);
  ok(g.playerAction('A', { op: 'answer', text: 'a' }));
  ok(g.hostAction({ op: 'kick', id: 'C' }));
  assert.equal(view(g).phase, 'answer');
  ok(g.playerAction('B', { op: 'answer', text: 'b' }));
  assert.equal(view(g).phase, 'judge');
  assert.deepEqual(view(g).current.answers.map((x) => x.playerId), ['A', 'B', 'D']);
});

test('Ausgeschiedene und Zuschauer antworten nicht, kein Joker, kein Richtig/Falsch für alle', () => {
  const { g } = setup(['A', 'B', 'C']);
  ok(g.hostAction({ op: 'start' }));
  ok(g.join('Z', 'Zuschauer'));
  ok(g.hostAction({ op: 'lives', id: 'C', delta: -1 }));
  ok(g.hostAction({ op: 'lives', id: 'C', delta: -1 }));
  ok(g.hostAction({ op: 'lives', id: 'C', delta: -1 }));
  ok(g.hostAction({ op: 'ask', question: 'Q' }));
  assert.deepEqual(view(g).current.answers.map((x) => x.playerId), ['A', 'B']);
  assert.ok(g.playerAction('C', { op: 'answer', text: 'c' }).error);
  assert.ok(g.playerAction('Z', { op: 'answer', text: 'z' }).error);
  assert.ok(g.playerAction('A', { op: 'swap' }).error);
  assert.ok(g.hostAction({ op: 'swap' }).error);
  assert.ok(g.hostAction({ op: 'judge', ok: true }).error);
  assert.ok(g.hostAction({ op: 'next' }).error, 'Frage läuft: erst Zeit beenden');
});

test('Mündlicher Modus: tippen geht weiterhin nicht', () => {
  const g = createGame();
  ['A', 'B'].forEach((n) => g.join(n, n));
  ok(g.hostAction({ op: 'start' }));
  ok(g.hostAction({ op: 'ask', question: 'Q' }));
  assert.ok(g.playerAction('A', { op: 'answer', text: 'x' }).error);
  assert.equal(g.viewFor('host').current.answers, undefined);
});

test('Antworten werden gekürzt und gesäubert', () => {
  const { g } = setup(['A', 'B']);
  ok(g.hostAction({ op: 'start' }));
  ok(g.hostAction({ op: 'ask', question: 'Q' }));
  ok(g.playerAction('A', { op: 'answer', text: '  a\u0000b\n' + 'x'.repeat(500) }));
  const a = view(g, 'A').current.answers.find((x) => x.playerId === 'A').text;
  assert.ok(a.startsWith('a b '));
  assert.equal([...a].length, 100);
});
