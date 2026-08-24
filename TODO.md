# TODO

- [ ] `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per Build-Schritt zu einem
      Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt aber wartbar).
- [ ] Tests für `Panel/apps/web` (Dashboard) schreiben — aktuell 0 Tests, alles sitzt nur in
      `server`/`ingress-api`.
- [ ] Resource-Version `0.2.0` als `VersionBundle` im Panel registrieren (fehlt noch, `integrity
      mismatch ... unknown version "0.2.0"` in den Logs — folgenlos solange nur admin-owned
      Lizenzen testen, aber Pflicht vor echtem Kunden-Rollout).
