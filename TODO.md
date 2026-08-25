# TODO

- [ ] `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per Build-Schritt zu einem
      Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt aber wartbar).
- [x] Vitest-Tests für `Panel/apps/web` (`lib/format.ts`, `lib/map/coordinate-utils.ts`) — erster
      Schritt, läuft automatisch in CI mit.
- [x] Playwright-E2E für `apps/web` (Session, Bans, Config-Save, Redeem gegen echten Stack mit
      Postgres/Redis in CI) — 5 Tests, laufen im CI-Job `Panel e2e (Playwright)`.
- [ ] Resource-Version `0.2.0` als `VersionBundle` im Panel registrieren — zurückgestellt, erst
      relevant vor echtem Kunden-Rollout (noch Dev-Phase, kein Release/Beta).
- [ ] Evidence-Clips aus dem lokalen Dateisystem der `ingress-api` in externen Objektspeicher
      auslagern (Serverplatte entlasten). Anforderungen: Upload läuft **nach** der bereits
      durablen lokalen Ban-/Spool-Grenze und asynchron, darf den Ban-/Kick-Pfad also nie
      verzögern; Retention/Orphan-Regeln (15 Min unvollständig, 7 Tage verwaist) müssen im
      Zielspeicher genauso greifen; `evidenceHash` bleibt die Integritätsgrenze.
      **`evidenceUrl` bleibt unverändert eine Panel-URL** (`handlers.ts`s
      `${EVIDENCE_PANEL_API_URL}/api/licenses/{licenseId}/evidence/{captureId}`) und das Panel
      liefert die Bytes weiter selbst aus (`apps/server/src/routes/evidence.ts` holt sie
      serverseitig mit `x-wails-evidence-token` von der ingress-api). Der Austausch passiert
      ausschließlich hinter dieser Grenze im lesenden ingress-api-Handler; Browser, Discord-
      Embeds und Logs sehen den Speicherort dadurch nie. Eine Storage-/Share-URL direkt in
      `evidenceUrl` zu speichern ist ausgeschlossen: sie würde die MANAGE_BANS-Prüfung und die
      Manifest-Redaktion aushebeln (jeder mit Link käme an den Clip), in Kunden-Discords landen
      und die Capture-ID-Regexe in `routes/bans.ts` und `handlers.ts` brechen. Zu klären vor der Umsetzung: Evidence ist personenbezogene Aufnahme fremder
      Spieler mehrerer Kundenlizenzen – Ablageort, Auftragsverarbeitung und Löschkonzept
      entscheiden über die Wahl. Google Drive (privates Konto) ist technisch machbar, aber
      dafür der schlechtere Kandidat als S3-kompatibler Speicher (R2/B2): Consumer-ToS,
      API-Quota bei Ban-Bursts und Mandantentrennung sprechen dagegen.
