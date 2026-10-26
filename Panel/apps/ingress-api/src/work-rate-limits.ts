export const MESSAGE_WORK_RATE_LIMITS = {
  // Normal cadence is one heartbeat per 15 seconds (4/min). Recovery heartbeats run on their own
  // backoff on top of that, so six left almost no headroom: a single ban put the resource into
  // offline reconciliation and the resulting recovery attempts closed the socket for exceeding
  // this budget. Ten still bounds a tiny payload from becoming an unlimited ServerInfo write.
  heartbeat: { capacity: 10, windowMs: 60_000 },
  healthReport: { capacity: 4, windowMs: 60_000 },
  // Console moderation is human-driven. A separate cap prevents a compromised licensed server
  // from turning authenticated unban lookups into an unbounded database-write path.
  unban: { capacity: 20, windowMs: 60_000 },
  // Ban cache refresh runs every 10 seconds (6/min), and the resource now enforces its own five
  // second floor across every caller, capping it at 12/min even while reconciling a queued ban.
  // Sixteen leaves room for that plus a forced boot/unban refresh without allowing repeated full
  // relational reads. Eight used to sit below the resource's own worst case, which turned a normal
  // ban into a closed socket.
  getBans: { capacity: 16, windowMs: 60_000 },
  // Proposals are batched by the resource and only sent for routes it has not already
  // proposed this boot, so a healthy server sends a handful right after startup.
  proposeEventRoutes: { capacity: 12, windowMs: 60_000 },
  getEventRoutes: { capacity: 8, windowMs: 60_000 },
  getPolicy: { capacity: 6, windowMs: 60_000 },
  // Bundle selection/load and integrity reference hashing are boot/recovery operations.
  getUpdate: { capacity: 2, windowMs: 60_000 },
  reportIntegrity: { capacity: 2, windowMs: 60_000 },
  // A complete upload decodes and hashes up to 4 MiB and performs multiple filesystem writes.
  // The local FXServer spool holds 205 captures, so 240/min drains a full outage backlog plus
  // retries without forcing a reconnect while remaining far below the generic evidence burst.
  evidenceUpload: { capacity: 240, windowMs: 60_000 },
  // One external Steam API call per connecting player with a steam: identifier. Generous enough
  // for normal join traffic, bounded so a repeatedly-reconnecting banned player can't turn this
  // into an unlimited external-API-call path.
  checkSteamBan: { capacity: 30, windowMs: 60_000 },
  // One in-memory lookup per connecting player, only while a license has an allowed-countries list.
  // A restart brings a whole player queue in at once, and a budget that closed the socket there would
  // turn a join burst into a reconnect loop, so this sits well above any real join rate.
  lookupCountry: { capacity: 600, windowMs: 60_000 },
  // The resource spaces screenshot requests at least 125 ms apart across all players (8/s, 480/min),
  // and only while a staff browser holds a lease. 720/min leaves a margin for a reconnect burst
  // while still bounding what a compromised licensed server can push into Redis.
  playerScreenshot: { capacity: 720, windowMs: 60_000 },
  // Only reachable when bannedIdentifiers already matched - i.e. only a banned identity retrying
  // reconnects can trigger this at all. Bounded so that retry loop can't hammer the evidence store.
  getBanEvidence: { capacity: 20, windowMs: 60_000 },
  // In-game admin panel reads (admin list, lookup, logs, bans, globe, stats, TURN). server.lua
  // spends at most 60 a minute across every admin together, so a busy staff team never reaches this
  // and a compromised server still cannot turn it into an unbounded database read.
  ingameQuery: { capacity: 120, windowMs: 60_000 },
} as const;
