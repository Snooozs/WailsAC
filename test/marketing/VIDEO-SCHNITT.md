# Marketing-Videos schneiden (Wails Shorts)

Anleitung für jeden Agenten, der aus einer Aufnahme des Owners ein fertiges Short-Video baut.
Stand 2026-09-23, entstanden beim Schnitt von `0923 (1)` → `0923-1-short-v2.mp4`.

## Ablauf in einem Satz

Owner nimmt das Maskottchen vor dem Greenscreen mit OBS auf → erzeugt in CapCut nur Auto-Untertitel
(Transkript) → der Builder schneidet die **Rohdatei** mit ffmpeg und rendert das fertige Video
inklusive Untertitel, B-Roll, Musik und Effekten. CapCut wird **nur gelesen**, nie beschrieben.

## 1. Aufnahme (macht der Owner)

- Resource `test/marketing/wails-greenscreen/` auf dem **Testserver**, eigener Account in einer
  Bypass-Gruppe (eine Skript-Kamera sieht für die Freecam-Detection wie Freecam aus).
- `/greenscreen`, `/gscam half`, `/gstalk auto`. Der Char schaut per Look-At in die Kamera und
  gestikuliert automatisch beim Sprechen (`/gsauto`).
- OBS-Mikrofilter: Rauschunterdrückung (RNNoise) → Noise Gate → Kompressor → Limiter.
  Mikro eine Handbreit vom Mund, vom PC weggedreht.
- **Frei sprechen statt ablesen.** Versprecher sind egal: Satz einfach nochmal sagen, der Schnitt
  nimmt den besten Take. Nach jedem Satz kurz Pause machen.
- UI-Reste vermeiden: `cl_drawfps 0`, Voice-HUD aus. Im Schnitt wird ohnehin auf den Char gecroppt.

## 2. CapCut (macht der Owner)

Aufnahme importieren → Text → Auto-Untertitel → speichern → **CapCut komplett schließen** →
Projektnamen nennen. Das Projekt liegt unter
`%LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft\<Name>`.

**Nie in ein CapCut-9-Projekt schreiben.** CapCut hält die echte Timeline in
`Timelines\<id>\draft_content.json` und überschreibt beim Öffnen jede Änderung an der Root-Datei.
Lesen (Wörter + Zeitstempel über SmartCuts `CapCutProject.get_subtitle_segments()`) funktioniert.

## 3. Schnitt-Regeln: was rein, was raus

**Pro Aussage genau ein Take.** Das ist meist der letzte vollständige und flüssige. Die Takes stehen
als `(start, ende)` in Quellsekunden in der `EDL`-Liste des Builders, **in Abspielreihenfolge**.

Raus:
- Stotterer, abgebrochene und doppelte Takes
- Mikrotests („test test eins zwei“)
- Denkpausen und Meta-Kommentare („hm was soll ich noch sagen“, „hört sich kacke an“)
- Pausen über 0,6 s innerhalb eines Takes (macht der Builder automatisch)

Reihenfolge, auch wenn der Owner sie anders eingesprochen hat:

1. **Hook** mit dem Problem („Alle FiveM-Server haben ein gemeinsames Problem …“)
2. **Story** (Cheater mit Silent Aim → „Das wird dir mit Wails nicht passieren“)
3. **Features** (Standalone, Multistream, Ban/Kick/Nachricht)
4. **Vertrauen** (Testlaufzeit, jeder Ban mit Beweis, Bypass für Admins)
5. **Preis** („ab 15 € im Monat oder Lifetime für 80 €“, „alle Detections immer dabei“)
6. **CTA + Outro** („öffne ein Ticket“ → wailsac.eu, Link in Bio → „bis dahin, tschau“)

Preis und Link stehen **immer am Ende**. Länge: 60–95 s für Shorts und Reels, für TikTok eher ≤ 60 s.

### Inhaltliche Grenzen: diese Aussagen werden geschnitten, auch wenn sie gut klingen

- **Vergleichende Werbung** („bessere Detections als jedes Anticheat“) ist in Deutschland
  abmahnbar (UWG), solange sie nicht belegbar ist.
- **„Noch nie gebypasst“ / „unbypassbar“ / „NoClip wurde nie umgangen“** ist eine Einladung an
  Cheater. Kein Anticheat kann alles garantieren.
- **Keine Namen von Cheat-Menüs.** Im Bild werden sie verpixelt.
- **Keine Detection-Interna**, Schwellen oder vollen Ban-Gründe. Gezeigt wird höchstens der
  Detection-Typ. Den Grund sehen bewusst nur Admins.
- **Preise und Features** nur so, wie sie im Shop bzw. in `discord-bot/src/support-knowledge.js`
  stehen.
- **Ban-Clips** nur vom eigenen Testserver, mit einem Testaccount ohne Bypass-Gruppe.

Fällt so eine Aussage beim Schnitt auf, dem Owner in der Antwort sagen, dass und warum sie fehlt.

### Transkript-Korrekturen

Die CapCut-Spracherkennung verhört sich zuverlässig bei:
- `wales` → WAILS
- `five m` / `fünf m` → FIVEM
- `anti cheat` / `antidote` / `antischied` → ANTICHEAT
- `qbico` → QBCORE
- `wales ac punkt de u` / `waze ac punkt eu` → WAILSAC.EU
- `bob menus` → MOD-MENÜS
- `gottmode` → GODMODE
- `bann` / `band` → BAN
- `fünfzehn euro` / `achtzig euro` → 15 € / 80 €

Die Liste steht als `MERGE`/`SINGLE` im Builder. Jedes neue Projekt im Dry-Run lesen und die Liste
ergänzen.

## 4. Look

- **Format:** 1080×1920 bei 30 fps.
  - Oben: Logo + „WAILS ANTICHEAT“.
  - Darunter: B-Roll-Slot (1080×608, rote Linien).
  - Dann: Untertitel.
  - Unten: das chroma-gekeyte Maskottchen.
- **Hintergrund:** das Dreiecksmuster aus `Logos/wails_logo_v1.png`, abgedunkelt, leicht
  weichgezeichnet und sehr langsam driftend. **Kein Puls auf die Kick** (Owner-Vorgabe 2026-10-03:
  flackert). Ohne Weichzeichner flimmern die dünnen Gitterlinien bei Subpixel-Bewegung.
- **B-Roll:**
  - **Statisch, kein Pan.** Ein langsamer Pan springt in ganzen Pixeln und wirkt wie Lag.
  - Quellen: Website-Screenshots (Hero, Multistream, Evidence, Docs-Bypass, Preise) und selbst
    gerenderte Texttafeln. Die Tafel wechselt passend zum gesprochenen Satz.
  - Übergänge: 0,35 s xfade plus Glitch (RGB-Versatz und Rauschen).
- **Untertitel:**
  - Großbuchstaben, höchstens 3 Wörter bzw. 18 Zeichen pro Block.
  - Getrennt wird rekursiv an der längsten Sprechpause. Kein Block endet auf ein Funktionswort
    (EIN, MIT, IM …), kurze Einzelwörter werden an den Nachbarn gehängt.
  - Aufbau: ein durchgehender **weißer Basis-Text** pro Block, darüber eine Ebene, auf der nur das
    aktive Wort farbig ist.
  - Wortwechsel als **echte Kreuzblende (70 ms)**, niemals eine Lücke zwischen zwei Events. Das
    ergibt Flackern.
  - Einzelne Wörter nie skalieren. Das verschiebt die Nachbarwörter.
  - Aktive Wörter sind rot, **positive Wörter grün** (Standalone, Supported, Beweis, Preise …).
- **Effekte:**
  - Maskottchen fährt zum Start von unten rein.
  - Zoom-Punch auf 112 % bei Schlüsselwörtern.
  - Höchstens 4 schräge Slam-Wörter, auf der Brust (y = 1440, nicht über dem Mund), drei davon
    mit Screen-Shake und Boom.
  - CTA: Button „WAILSAC.EU“ + „LINK IN BIO“ + „WELCHES FEATURE ALS NÄCHSTES? KOMMENTIER ↓“,
    B-Roll dahinter abgedunkelt.
- **Nicht verwenden:**
  - Emoji: libass rendert keine Farb-Emoji.
  - Fremde Musik oder Meme-Sounds: Lizenzproblem.
  - Material mit dem Label „der wails typ oder so“ aus dem Multistream-Bild der Startseite.

## 5. Audio

- **Stimme:** Hochpass → Entrauschen → Noise Gate (−20 dB, nicht stumm) → EQ (−250 Hz, +4 kHz)
  → De-Esser → Kompressor → **gemessene, feste Anhebung** auf −15 LUFS → Limiter bei −3 dBFS
  **nach** der Anhebung.
- **Kein dynamisches `loudnorm` auf der Stimme.** Es drückt Spitzen platt und klingt übersteuert.
- **Mix:** Stimme 5 dB unter Musik und Effekten (Owner-Wunsch). Die Musik wird unter der Stimme per
  Sidechain geduckt.
- **Musik und Effekte werden mit `synth.py` selbst erzeugt:** Beat mit 128 BPM in a-Moll, Impact,
  Whoosh, Glitch, Boom, Riser, Ding. Jeder Sound bekommt 3 ms Fade-in, weil ein harter Start bei
  t = 0 am Limiter vorbeirutscht.
- **Endmix:** Float-Zwischendatei → messen → feste Anhebung auf −14 LUFS → Limiter bei −3 dBFS
  (AAC erzeugt zusätzliche Spitzen zwischen den Samples) → Video wird nur kopiert.
- **Sollwerte am fertigen Video:** I = −14 ± 0,5 LUFS, True Peak ≤ −1 dBFS,
  `astats` Flat factor = 0.

## 6. Builder bedienen

**Seit 2026-10-03 liegt ein Builder im Repo: [`builder/`](builder/).** Der alte Arbeitsordner unten ist
mit einem PC-Reset verloren gegangen, deshalb ist der Code jetzt eingecheckt. Er braucht
`py -m pip install --user pillow numpy imageio-ffmpeg`, Python 3.10+ und die Windows-Schriften Impact,
Segoe UI und Consolas. Kein Maskottchen: Die B-Roll-Box ist größer, darunter stehen die Untertitel.

- `py build.py <video> --preview --dry` zeigt Untertitel-Blöcke und Szenen-Timing und schreibt Stills
  nach `Videos\Wails\_builder\stills`.
- `py build.py <video> --preview` rendert mit der Windows-Stimme Zira. Das ist nur eine Vorschau für
  Timing und Layout und wird nie gepostet.
- `py build.py <video>` macht den finalen Render mit ElevenLabs. Den Key setzt der Owner selbst als
  Benutzer-Umgebungsvariable `ELEVENLABS_API_KEY`. Pro Skripttext gibt es **genau eine**
  Generierung, die unter `Videos\Wails\_builder\voice` gecacht wird. Ändert sich der Text, wird neu
  generiert, und das kostet Credits.
- **Stimme über den ElevenLabs-Connector** (Owner-Vorgabe 2026-10-03, kein API-Key nötig): mit
  `creative_generate_speech` erzeugen, Stimme Marcus `y0s2ExEMuum3muUnA6Zd`, Modell
  `eleven_multilingual_v2`, `generations_count: 1`. Die MP3 aus `media[].url` nach
  `Videos\Wails\_builder\voice\` laden und dann `py build.py <video> --voice-file <mp3>` ausführen. Das
  Transkript des Connectors hat keine Wortzeiten. `voice.align_to_audio` legt die Wörter deshalb
  lokal auf die Sprechpausen der Aufnahme, das reicht bei sauberem TTS.
- **Eigene Musik:** In `STYLE` den Eintrag `"music_file"` auf eine Datei in
  `Videos\Wails\_input\music\` setzen, dazu `"music_start"` in Sekunden. Die Datei kommt nie ins
  Repo. Ohne `music_file` erzeugt `synth.py` den Beat.
- Ein Video ist ein Modul `builder/videos/<name>.py` mit `SCRIPT`, `MERGE`, `GOOD_WORDS`, `SCENES`,
  `SLAMS`, `PUNCH`, `SFX` und `STYLE`. Wiederverwendbare Szenen liegen in `scenes.py`, Musik und
  Effekte in `synth.py`.
- Die Ausgabe landet in `Videos\Wails\en\<name>.mp4`. Der Builder prüft Loudness und True Peak selbst.
- **Gameplay-Aufnahmen** (seit 2026-10-03, Video `last_seconds`): Rohclips nach
  `Videos\Wails\_input\footage\` kopieren, nie ins Repo. `footage.Footage` dekodiert den Ausschnitt
  einmal vor dem Rendern, verpixelt den Namen des Cheat-Menüs **in jedem Frame** (`NameHider`, Template-
  Matching, weil das Menü beim Aufnehmen verschoben wird), croppt Overlays (FPS, NVIDIA, Konsole,
  Minimap) weg und cacht JPEGs unter `_builder\footage`. Ausgabe prüfen: unsichere Treffer stehen im
  Log, `_builder\footage\<key>-hidden.jpg` zeigt jeden verpixelten Frame.
- `scenes.ClipScene` spielt einen Clip in Echtzeit und richtet ihn am **Szenenende** aus: der Kick landet
  immer kurz vor der nächsten Szene, egal wie lang der Satz ist. Timer (Countdown oder Stoppuhr) zeigen
  Quellsekunden, also eine echte Messung. „Eingeschaltet“ = erster Frame, in dem der Menü-Schalter rot
  wird (bzw. bei Freecam der erste Freecam-Frame), „Kick“ = letzter Spiel-Frame; beides bei 60 fps
  gemessen. Ist eine Szene zu kurz, um das Einschalten zu zeigen, wird **nicht** neu generiert, sondern
  in eine vorhandene Sprechpause Stille eingefügt (Schnittpunkt vorher auf digitale Stille prüfen).
- `scenes.BanCardScene` zeigt den echten Ban-Dialog vom Client. Nur der Mauszeiger wird retuschiert, der
  Ban-Text nie.
- **Marcus ist dem Owner zu langsam** (Feedback 2026-10-03). Eine fertige Aufnahme wird ohne neue
  Generierung mit `voice.respace()` nachbearbeitet: Tempo 1,22× (Tonhöhe bleibt), nur gelistete
  Abschnitte, neue Pausen. Pausen eng (0,1–0,35 s), Luft nur dort, wo ein Clip Zeit braucht. Beispiel:
  `VOICE_PLAN` in `videos/last_seconds.py`.
- `STYLE["music_start"]` darf eine Funktion der Timeline sein. So landet ein Drop des Songs genau auf
  einem Moment im Video (in `last_seconds`: die Stille vor dem Drop = letzte Countdown-Sekunde, der Drop
  = der Kick).

Alter Arbeitsordner auf dem Owner-PC (verloren): `C:\Users\Admin\Videos\Wails\_builder\`. Aktuell ist `build3.py`
mit `synth.py`. Dazu liegen dort Assets: B-Roll-PNGs, `bg.png`, `logo_tight.png` und die
Segoe-UI-Schrift (Microsoft-Font, **nicht ins Repo**).

Python ist das SmartCut-venv, darin sind SmartCut und numpy installiert:
`C:\Users\Admin\Tools\capcut-ai-editor\venv\Scripts\python.exe`.

1. In `build3.py` `PROJECT` und `OUT` setzen, die `EDL` mit den besten Takes füllen, bei Bedarf
   `BROLL`-Zeitpunkte, `SLAMS`, `PUNCH_WORDS` und `GOOD_WORDS` anpassen.
2. `python build3.py --dry` gibt Länge, alle Untertitel-Blöcke und das B-Roll-Timing aus.
   Blöcke lesen, Transkriptfehler in `MERGE`/`SINGLE` nachtragen.
3. `python build3.py` rendert (rund 1 Minute für 90 s).
4. Für die Handy-Vorschau eine Kopie unter 30 MB (`-crf 26`). Hochgeladen wird das Original.

### Variante: englische Videos mit KI-Stimme (ElevenLabs)

`build_tts.py` + `tts_videos.json` im selben Arbeitsordner. Pro Video stehen dort das gesprochene
Skript, B-Roll, Slams, Zoom-Punches und optional eine Pop-Liste.

- **Stimme:** Die Stimme kommt aus ElevenLabs, Account des Owners (Premium, kommerzielle Nutzung
  erlaubt). Verwendet wird „Marcus – Bright, Upbeat and Clear“ (`y0s2ExEMuum3muUnA6Zd`) mit
  `eleven_multilingual_v2` und **einer** Generierung pro Video (jede weitere kostet Credits). Die
  Datei wird als `voice/<name>.mp3` gespeichert.
- **Untertitel:** Der Untertitel-Text ist das Skript selbst, deshalb gibt es keine Verhörer.
  faster-whisper (`small.en`, im SmartCut-venv) liefert nur die Wort-Zeitpunkte, die per `difflib` dem
  Skript zugeordnet werden.
- **Maskottchen:** die Sprech-Passagen der Aufnahme `0923 (1)`, der Reihe nach.
- **Aussprache:** `wailsac.eu` wird als „Wails A C dot E U“ geschrieben, Preise als „fifteen
  euros“. `MERGE` macht daraus wieder WAILSAC.EU bzw. €15.
- **Ausgabe:** `Videos\Wails\en\<name>.mp4`. Mit `--dry` wird nichts gerendert, dann siehst du nur
  die Untertitel-Blöcke und das B-Roll-Timing.
- **TikTok-Serie (30 Videos):** Steht ein Video in der `order`-Liste von `tts_videos.json`, landet es
  als `Videos\Wails\tiktok\NN-<thema>.mp4`. Dort liegt auch `POSTING-PLAN.md` mit Captions und Hashtags.
- **Pro Video ein `style`-Block**, damit hintereinander gepostete Videos nicht gleich aussehen:
  - `music`: `house`, `trap`, `phonk`, `lofi` oder `dark`, dazu `key` als Transposition in Halbtönen.
  - `mascot`: `center`, `left` oder `right` (gespiegelt).
  - `captions`: `words` für Wort-für-Wort in Impact; sonst die Phrasen-Untertitel.
  - `hook`: eine deckende Hook-Tafel in den ersten ~1,5 s.
  - `xf`: eines von drei Übergangs-Sets.
  - `grade`: `red`, `dark` oder `hot`.
  - `border`: Rahmenfarbe der B-Roll-Box.
  Zwei direkt aufeinanderfolgende Videos bekommen nie denselben Musikstil.
- **Token-Treffer prüfen:** `broll`/`slams` treffen das *erste* Vorkommen eines Worts. Bei „AND“,
  „THE“, „YOU“, „IF“ usw. fast immer mit Zählindex (`["AND", "bild.png", 2]`) arbeiten und im
  `--dry`-Output kontrollieren, ob die Zeiten aufsteigen und zur Stelle passen.
- **Nur belegte Aussagen:** Vor jedem neuen Skript das Feature im Code bzw. auf der Website
  nachprüfen (Preise in `Panel/apps/server/src/lib/plans.ts`, Rechte im Prisma-Enum `Permission`,
  Webhook-Kanäle in `license-configuration.ts`). Nie live getestete Features (z. B. das
  Ban-Hologramm) kommen nicht in die Werbung.

## 7. Qualitätscheck vor der Abgabe

- Standbilder an Übergängen, Slams und CTA ziehen und ansehen: keine UI-Reste, nichts verdeckt den
  Mund, Texte lesbar.
- Wortwechsel Frame für Frame prüfen: kein Frame ohne Untertitel, keiner mit zwei weißen Wörtern.
- Loudness, True Peak und Flat factor messen (Sollwerte siehe Abschnitt 5).
- Dem Owner sagen, welche Aussagen bewusst geschnitten wurden (Abschnitt 3).

## 8. Bekannte Fallen

| Problem | Ursache | Lösung |
|---|---|---|
| Änderungen im CapCut-Projekt verschwinden | CapCut 9 überschreibt aus `Timelines\` | nur lesen, Rohdatei selbst schneiden |
| ffmpeg: „Cannot allocate memory“ | umsortierte Takes aus einem dekodierten Stream puffern | jeden Take als eigenen `-ss`/`-t`-Input |
| `%` fehlt auf einer Texttafel | drawtext expandiert `%` | `expansion=none` |
| ASS-Tags kaputt (`{n7`, Tab statt `\t`) | Backslashes über Bash-Heredoc | Python-Dateien mit dem Write-Tool schreiben |
| Stimme klingt übersteuert | dynamisches `loudnorm` | feste gemessene Anhebung + Limiter |
| True Peak > 0 dB am Anfang | Sound startet hart bei t = 0 | 3 ms Fade-in, Intro-Impact bei 0,03 s |
| B-Roll „laggt“ | Pan in ganzen Pixeln | statische Bilder |
| DaVinci Resolve per MCP | Free-Version sperrt externes Scripting | nicht verwenden |
| Texttafel: „No option name near …“ | `:` im Tafeltext, trotz Anführungszeichen | Doppelpunkt vermeiden (`=`, `·`, `→`) |
| Texttafel bricht bei Apostroph ab | `'` beendet den drawtext-Text | typografisches `’` verwenden |
| synth.py: „expected non-negative integer“ | negative Tonart im Zufalls-Seed | Seed mit `abs(...)` |
