# TODO

- [ ] `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per Build-Schritt zu einem
      Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt aber wartbar).
- [x] Vitest-Tests für `Panel/apps/web` (`lib/format.ts`, `lib/map/coordinate-utils.ts`) — erster
      Schritt, läuft automatisch in CI mit.
- [ ] Playwright-E2E für `apps/web` (Login, Bans, Config-Save, Redeem gegen echten Stack) —
      zweiter, größerer Schritt. Braucht Docker-Services (Postgres/Redis) in CI, die es noch
      nicht gibt. `playwright` liegt schon als Dependency in `apps/web/package.json`, aber
      ungenutzt.
- [ ] Resource-Version `0.2.0` als `VersionBundle` im Panel registrieren — zurückgestellt, erst
      relevant vor echtem Kunden-Rollout (noch Dev-Phase, kein Release/Beta).
