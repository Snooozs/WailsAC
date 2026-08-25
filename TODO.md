# TODO

- [ ] `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per Build-Schritt zu einem
      Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt aber wartbar).
- [x] Vitest-Tests für `Panel/apps/web` (`lib/format.ts`, `lib/map/coordinate-utils.ts`) — erster
      Schritt, läuft automatisch in CI mit.
- [x] Playwright-E2E für `apps/web` (Session, Bans, Config-Save, Redeem gegen echten Stack mit
      Postgres/Redis in CI) — 5 Tests, laufen im CI-Job `Panel e2e (Playwright)`.
- [ ] Resource-Version `0.2.0` als `VersionBundle` im Panel registrieren — zurückgestellt, erst
      relevant vor echtem Kunden-Rollout (noch Dev-Phase, kein Release/Beta).
