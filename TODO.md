# TODO

- [ ] `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per Build-Schritt zu einem
      Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt aber wartbar).
- [ ] Tests für `Panel/apps/web` (Dashboard) schreiben — aktuell 0 Tests, alles sitzt nur in
      `server`/`ingress-api`.
- [ ] Resource-Version `0.2.0` als `VersionBundle` im Panel registrieren — zurückgestellt, erst
      relevant vor echtem Kunden-Rollout (noch Dev-Phase, kein Release/Beta).
