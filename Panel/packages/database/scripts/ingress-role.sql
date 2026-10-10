-- DRAFT, NOT APPLIED AND NOT WIRED. Read before use.
--
-- A dedicated role for apps/ingress-api, so a compromised internet-facing ingress cannot read
-- or change account, session or payment tables. Today the ingress and the server both connect
-- as the table owner `wails`, which can do everything.
--
-- Apply once, as the owner, on a staging copy first:
--
--   psql "$OWNER_DATABASE_URL" -v ingress_password="$INGRESS_DB_PASSWORD" -f ingress-role.sql
--
-- Then point ingress-api's DATABASE_URL at wails_ingress in a separate, reviewed change.
--
-- The grant list was derived from the db.<model> calls in apps/ingress-api/src (excluding tests),
-- plus the relations those calls load with include/select and the raw readiness query. A table
-- the ingress needs and this file does not grant shows up as a 500 on that code path, so run the
-- ingress simulation (npm run simulate) against the staging database before switching over.
-- New tables added by later migrations are NOT granted automatically; add them here as well.

CREATE ROLE wails_ingress LOGIN PASSWORD :'ingress_password';

-- Read and write: what the ingress stores at runtime.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "bans",
  "ban_identifiers",
  "ban_identifier_aliases",
  "players",
  "player_identifiers",
  "player_sessions",
  "server_infos",
  "server_metrics",
  "global_stats",
  "server_logs",
  "dev_log_batches",
  "event_routes",
  "event_route_strict_resources"
TO wails_ingress;

-- Read only: configuration and identity the ingress checks but never writes.
GRANT SELECT ON TABLE
  "licenses",
  "versions",
  "version_bundles",
  "user"
TO wails_ingress;

-- Cuid ids need no sequences, but any serial column the models gained needs USAGE to insert.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO wails_ingress;

-- Deliberately not granted: "account", "session", "two_factor", "verification", "api_keys",
-- "pending_payments", "redemption_keys", "coupons", "audit_events", the ticket tables and
-- "chat_messages". The ingress does not use them.
