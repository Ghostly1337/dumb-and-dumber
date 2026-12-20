# Dumb and Dumber

Privates Quizspiel für Spieleabende: Der Host stellt reihum Fragen, wer dran ist, antwortet laut, am Rundenende wird abgestimmt, wer die dümmste Antwort hatte. Wer die meisten Stimmen bekommt, verliert ein Leben.

## So läuft ein Spiel
1. Host öffnet `/host.html`, die anderen scannen den QR-Code oder geben den Raumcode auf der Startseite ein.
2. Host lädt den Fragenpool (JSON) und stellt Leben, Fragen pro Runde und Zeitlimits ein.
3. Pro Frage: Host liest vor und klickt „Frage stellen“, die Frage erscheint bei allen. Der Spieler, der dran ist, sagt seine Antwort laut (20 s, Zeit läuft bei allen mit). Der Host sieht die Lösung und drückt **R** (richtig) oder **F** (falsch), auch schon vor Ablauf der Zeit.
4. Nach der Runde stimmen alle ab (nicht für sich selbst). Gleichstand → Stichwahl.
5. Leertaste = weiter.

### Modus „Alle gleichzeitig, Antwort tippen“
In der Lobby unter „Spielmodus“ wählbar. Statt reihum bekommen alle Lebenden dieselbe Frage und tippen ihre Antwort aufs Handy (eine Antwort, danach fest). „Fragen pro Runde“ ist dann die Zahl der Fragen für alle. Sind alle fertig oder ist die Zeit um, sieht der Host alle Antworten und markiert jede richtig oder falsch (Antworten wie die Lösung sind markiert, ein Klick macht sie richtig; leere sind schon falsch). „Auflösen“ zeigt allen alle Antworten. Abstimmung und Leben wie gewohnt, die Abstimmungsliste zeigt die getippten Antworten. Kein Joker in diesem Modus.

## Fragenpool
```json
{ "title": "Abend 1", "questions": [
  { "q": "Wie viele Beine hat eine Spinne?", "a": "8", "note": "Hinweis nur für den Host" }
] }
```
Auch möglich: eine Frage pro Zeile (`Frage | Lösung`) oder ein Jeopardy-Set/-Pool. Der Pool bleibt im Browser des Hosts, die Lösung sieht nur der Host. **Fragen nie ins Repo committen.**

Fragen-Editor unter `/editor.html` (Link in der Fragenliste beim Spiel leiten): Fragen ansehen, korrigieren, löschen, JSON importieren (zeigt vorher, was neu, schon vorhanden oder ähnlich ist) und als JSON exportieren. Doppelte Fragen werden markiert. Änderungen erscheinen sofort in einem offenen Host-Tab.

## Lokal starten
```
npm ci
SITE_PASSWORD=ein-langes-passwort node server.mjs
```
Dann http://localhost:3000 öffnen. Tests: `npm test`.

## Betrieb
Docker-Image (Coolify), Port 3000, Umgebungsvariablen `SITE_PASSWORD` und `TRUST_PROXY=1`. Keine Datenbank.
