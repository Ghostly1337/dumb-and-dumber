# Hinweise für Claude

## Arbeitsweise (verbindlich)
- Nutzer: Alexej, deutschsprachig, duzen, Anfänger bei Servern, will mitlernen: kurz erklären, was und warum. Fazit zuerst, Quellen.
- **Nie direkt auf `main` pushen.** Coolify baut `main` sofort live. Immer: Branch mit sprechendem Namen → PR (Text deutsch) → CI (`Tests`) grün → Alexej fragen, ob gemergt werden darf. Nur mit seinem ausdrücklichen „ja“/„merge“ für genau diesen PR mergen.
- GitHub nur über `gh api` (REST).
- Repo ist **privat** und muss privat bleiben. Trotzdem: **Quizfragen nie ins Repo committen** (die Fragenpools liegen bei Alexej; `fragen/` und `*.fragen.json` sind in `.gitignore`).

## Spielidee
Eigenes Spiel, nur das Prinzip ist von Quizshows mit Abwahl inspiriert. Keine Namen, Logos, Jingles oder Grafiken fremder Sendungen übernehmen.
- Beliebig viele Spieler (max. 30), Host stellt Fragen mündlich, die Frage steht trotzdem bei allen.
- Reihenfolge **A B C A B C** (nie A A B B C C), gleich viele Fragen pro Spieler und Runde (Einstellung `perPlayer`).
- Spieler antworten **mündlich**, es gibt kein Eingabefeld (Wunsch von Alexej, 14.12.2026). Alle sehen Frage, Zeit (Standard **20 s**) und wer dran ist. Der Host sieht die Lösung und markiert richtig/falsch, schon während die Zeit läuft oder danach (Sound bei beidem). Danach sehen alle das Ergebnis.
- Am Rundenende stimmen alle Lebenden ab, wer die dümmste Antwort hatte (Handy zeigt dazu die Fragen jedes Spielers mit ✓/✗), **nicht für sich selbst**. Meiste Stimmen = ein Leben weg (Standard 3 Leben). **Gleichstand → Stichwahl** zwischen den Gleichplatzierten; bleibt es gleich, verlieren alle Gleichplatzierten ein Leben. 0 Leben = raus.
- Joker „Frage tauschen“: einmal pro Spiel und Spieler (Handy, zweimal tippen, nur solange die Zeit läuft; Host kann ihn auch für den Spieler auslösen). Zurück zu „turn“, Host bekommt eine neue Zufallsfrage, die Zeit beginnt beim Stellen neu. Kein Zeit-Joker (Wunsch von Alexej, 15.12.2026).
- Modus „Alle tippen“ (`settings.mode = 'typed'`, Wunsch von Alexej, 20.12.2026), Standard bleibt `oral`: alle Lebenden bekommen dieselbe Frage und tippen (`op 'answer'`, einmal, max. 100 Zeichen). `perPlayer` = Fragen pro Runde. Fremde Antworten sieht der Host erst ab `judge`, Spieler erst bei `reveal` (Test prüft das). Host markiert je Antwort (`mark`, auch mehrere per `ids`), `reveal` erst wenn alles bewertet ist. Kein Joker. Abstimmung zeigt die Antworten (`history[].answer`).
- Richtig/falsch zählt nur als Statistik, Leben gehen nur über die Abstimmung verloren.
- Wer nach dem Start beitritt, schaut zu und spielt beim nächsten Spiel mit. Zuschauer sehen alles (auch die Abstimmung mit den Fragen), stimmen aber **nicht** mit ab. Ausgeschiedene stimmen weiter mit (nicht für sich, nur für Lebende; offline hält die Abstimmung nicht auf), Wunsch von Alexej, 20.12.2026.
- Namensliste (Wunsch von Alexej, 20.12.2026, wie in Jeopardy): Host kann in der Lobby Spielernamen vorgeben (`op 'roster'`, im Host-Browser gespeichert, wandert bei „Neuer Raumcode“ mit). Dann wählen Spieler am Handy per Knopf (Abfrage vor dem Beitritt: `op 'names'`), belegt = ein verbundener Spieler hat den Namen. Leere Liste = freie Eingabe. In der Lobby „Falscher Name? Neu wählen“ (`op 'leave'`, keine Sperre).
- Handys zeigen unter dem Spiel die Leben aller Mitspieler. Host-Knopf „Neuer Raumcode“ oben, jederzeit (beendet ein laufendes Spiel, alte Sperren gelten nicht mehr).
- Fragen: **zufällig aus einem Pool** (JSON, `public/js/questions.js`), nur im Browser des Hosts gespeichert. Bearbeiten im Fragen-Editor `/editor.html` (`public/js/editor.js`, Import mit Dubletten-Prüfung, Export im selben JSON-Format, das Claude für neue Fragen liefert). Seiten-/Dateinamen dürfen nicht „fragen“ enthalten (Test „keine Fragen-Dateien im Repo“). Lösung/Notiz sieht nur der Host. Auch Jeopardy-Sets/-Pools lassen sich laden.

## Technik
- Node 22, nur `ws` als Laufzeitpaket. `server.mjs` liefert `public/` aus, Passwort-Sperre in `middleware.js` (+ `lib/login-core.mjs`, `lib/session.mjs`), Spiel über WebSocket `/api/ws` (`lib/hub.mjs`).
- **Der Server ist die Quelle der Wahrheit** (`lib/game.mjs`, ohne Netzwerk testbar): Reihenfolge, Zeitlimits, Stimmen, Leben. Jeder Browser bekommt nur seine Sicht (`viewFor`). Neue Felder dort nie so einbauen, dass Spieler fremde Stimmen oder die Lösung sehen (Tests prüfen das).
- Keine Datenbank: Räume leben im Speicher, ein Neustart (Deploy) beendet laufende Spiele. Nicht während eines Spieleabends mergen.
- Spieler-ID = Hash aus Raum + Geräteschlüssel (localStorage), Host-Schlüssel ebenso: nach Funkloch/Neuladen kommt man als derselbe zurück.
- Wiederbeitritt (Dez. 2026): Neues Gerät/Browser mit gleichem Namen übernimmt den Platz nur, wenn der Spieler gerade offline ist (`alias` im Raum, `offlineSeat`); im laufenden Spiel zusätzlich erst, wenn der Host den Platz mit „frei“ freigegeben hat (`op 'free'`, `lockedSeat`, Sicherheitsprüfung 21.12.2026). Zweiter Tab derselben Person: alte Verbindung bekommt Code 4009 und ruht mit „Hier weitermachen“, statt sich neu zu verbinden. Der Browser verbindet sich selbst neu, wenn 40 s nichts vom Server kommt oder das Handy aus dem Standby aufwacht.
- Sicherheit: Namen und Fragen nur per `textContent` (Helfer `E.el`), nie `innerHTML`. Keine Inline-Skripte, kein `style="…"`, keine CDNs (CSP `script-src 'self'; style-src 'self'`). Styles per Klasse oder CSSOM (`el.style.x = …`). Neue Seiten/Ordner in `pathAllowed` (`middleware.js`) und ggf. `Dockerfile` eintragen. WebSocket nur mit Login-Cookie und gleicher Herkunft.
- Sounds sind selbst erzeugt (Web Audio in `public/js/common.js`), keine Audiodateien.
- Umgebungsvariablen: `SITE_PASSWORD` (Pflicht, ≥ 10 Zeichen), `TRUST_PROXY=1` hinter Coolify/Traefik, `PORT` (Standard 3000).
- Tests: `npm test` (Unit + Playwright-Browser mit Host und mehreren Handys). CI führt dasselbe aus und baut das Docker-Image.
- Design „Klassenarbeit“ (Dez. 2026): Grund ist die dunkle Schultafel, Bleistiftgelb `--gelb` nur für „du/dran/Aktion“, Grün/Rot nur für richtig/falsch. Nach der Bewertung steht der Name des Spielers auf einem Zettel aus Karopapier in Kuli-Blau (`E.slip`), der Host korrigiert wie mit dem Stift: Haken oder Durchstreichen (`E.mark`, einzige Animation). Fragen der Runde mit ✓/✗ (`E.qlog`), Stimmen als Strichliste (`E.tally`), Leben als gelbe Punkte. Handschrift Shantell Sans (OFL, selbst gehostet in `public/fonts`) nur für Logo, Zettel, Raumcode und Sieger; alles andere Systemschrift. Keine Versalien-Labels, keine Karten-Kästen um alles.
