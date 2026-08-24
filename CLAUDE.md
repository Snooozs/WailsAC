# Wails Anticheat

Die gesamte Projektdokumentation (Architektur, Konventionen, sicherheitskritische Pfade, bekannte
Fallen) steht in **[AGENTS.md](AGENTS.md)** — eine einzige Datei für alle Agenten: Codex liest sie
nativ ein, Claude Code importiert sie über die Zeile am Ende dieser Datei.

Diese Datei enthält bewusst **keinen eigenen Inhalt**. Vom 2026-07-25 bis 2026-08-24 waren
`AGENTS.md` und `CLAUDE.md` zwei eigenständige ~100-KB-Dokumente und sind einen Monat lang
auseinandergelaufen — mit widersprüchlichen Aussagen zu Script-Error-Bans, Rate-Limits,
Verzeichnisstruktur, Discord-Bot und Clientloader. Genau der Fehler, den Regel Nr. 1 des Rewrites
verhindern soll, nur eine Ebene höher.

**Doku-Änderungen gehören ausschließlich in `AGENTS.md`.** Hier nie wieder Inhalt einfügen.

@AGENTS.md
