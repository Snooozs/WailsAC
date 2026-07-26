# Wails Panel – Umsetzungsliste

## Teil 1: Server, Historie und Beweismaterial

- [x] Server zentral unter „Servers“ anzeigen, nach Servername/Lizenz suchen und neue Lizenzen erstellen.
- [x] Server-Detailseite mit Spielern, Spielzeit, Logs, Devlogs und Lizenzdaten.
- [x] Spielerhistorie dauerhaft behalten; aktive Bans widerrufen statt historische Datensätze zu löschen.
- [x] Evidence beim Widerruf eines Bans aus dem Evidence-Storage entfernen.
- [x] Gameplay-Proof pro Lizenz schaltbar (Video + Screenshot oder keine Evidence-Anforderung).

## Teil 2: Devlogs, Konfiguration und Panel-UX

- [x] Devlogs in der Serveransicht mit Umschalter „Server side“ / „Players“.
- [x] Alte Configuration-Felder aus dem Vorgänger als getrennte, typisierte Server-Settings verwalten; Detection-Toggles bleiben davon getrennt.
- [x] Ticket-Staff-View mit Kompakt-Umschalter.
- [x] Health/Status nur in der Admin-Serveransicht anzeigen.
- [x] Map aus der Navigation entfernt.
- [x] API-Key-Funktionen vorübergehend deaktiviert.

## Teil 3: Releases, Coupons und Zahlungen

- [x] Versionen aktivieren/rollbacken und inaktive Versionen löschen; aktive Release-Bundles bleiben geschützt.
- [x] Coupons auf bestimmte aktuellste Versionen begrenzen.
- [x] Drei sichtbare Zahlungswege: Crypto automatisiert, PayPal und Giftcards/Paysafe ausschließlich manuell über ein Support-Ticket. Providername/API bleibt aus der UI heraus.

## Teil 4: Detection-/Logging-Parität aus dem Vorgänger

- [ ] Vorgängerprojekt `C:\Users\Admin\Documents\GitHub\WailsAC` vollständig inventarisieren: alle zusätzlichen Ban- und Log-Kategorien als Anforderungen dokumentieren.
- [ ] Zu inventarisieren sind mindestens die Altprojekt-Bereiche Executor/Client/Health/Events/Misc, Weapon/Projectile, Vehicle/Ped/Object, Explosion/Particle sowie Premium/Beta; dazu jeweils Ban-Grund, Schweregrad, Console-/Discord-Log und Evidence-Verhalten festlegen.
- [ ] Die Detection-Implementierung selbst bleibt beim User (Repo-Regel Nr. 2). Danach Infrastruktur ergänzen: einheitliche Ban-/Log-Payloads, server-autoritatives Routing, Rate-Limits, Deduplizierung, Audit-Historie und Panel-Filter für jede freigegebene Kategorie.
- [ ] Für jede später freigegebene Detection eine False-Ban- und Replay-Testmatrix ergänzen; keine Detection ungeprüft in Produktion aktivieren.

## Verifikation / Deployment

- [x] TypeScript-Checks, Builds und Ingress-Tests lokal ausgeführt.
- [ ] Prisma-Migration gegen eine laufende PostgreSQL-Instanz ausführen und anschließend Integrationstests mit echten Tabellen wiederholen.
- [ ] Wails-Ressource ist in den lokalen FVM-Testserver synchronisiert; FXServer-Restart und Live-Ban/Evidence-Test bleiben ein manueller Schritt.
- [ ] Produktionsdeployment erst nach verfügbarer Datenbank, Secrets und Deployment-Zugang durchführen; lokale Builds allein sind kein Production-Nachweis.
