// A small made-up repository in which every check answers "holds", and a policy that says everything the code does. The
// tests change one thing in it at a time and look at what the check answers.
import { itemsOf } from './load.mjs'
import { memoryRepo } from './load.mjs'

const schema = `
enum IdentifierType {
  STEAM
  DISCORD
  LICENSE
  FIVEM
  XBL
  LIVE
  IP
  HWID
  OTHER
}
model User {
  id       String @id
  username String
  email    String
  name     String?
  image    String?
}
model Account {
  id         String @id
  accountId  String
  providerId String
  userId     String
  user       User   @relation(fields: [userId], references: [id], onDelete: Cascade)
}
model Session {
  id        String  @id
  token     String
  ipAddress String?
  userAgent String?
  userId    String
  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)
}
model TwoFactor {
  id          String @id
  secret      String
  backupCodes String
}
model AuditEvent {
  id        String   @id
  actorId   String?
  actorName String?
  licenseId String?
  ipAddress String?
  userAgent String?
  createdAt DateTime
}
model License {
  id         String @id
  serverIp   String?
  serverName String
  settings   Json
}
model ServerInfo {
  licenseId String @id
  license   License @relation(fields: [licenseId], references: [id], onDelete: Cascade)
  isOnline  Boolean
  version   String?
  health    Json?
}
model Member {
  id          String       @id
  licenseId   String
  license     License      @relation(fields: [licenseId], references: [id], onDelete: Cascade)
  permissions String[]
}
model Player {
  id              String @id
  licenseId       String
  license         License @relation(fields: [licenseId], references: [id], onDelete: Cascade)
  playerName      String
  playTimeSeconds Int
}
model PlayerIdentifier {
  id       String @id
  playerId String
  player   Player @relation(fields: [playerId], references: [id], onDelete: Cascade)
  value    String
}
model PlayerSession {
  id              String   @id
  licenseId       String
  license         License  @relation(fields: [licenseId], references: [id], onDelete: Cascade)
  joinedAt        DateTime
  leftAt          DateTime?
  durationSeconds Int?
}
model Ban {
  id            String   @id
  licenseId     String
  license       License  @relation(fields: [licenseId], references: [id], onDelete: Cascade)
  reason        String
  detectionType String
  bannedBy      String
  bannedAt      DateTime
}
model BanIdentifier {
  id    String @id
  banId String
  ban   Ban    @relation(fields: [banId], references: [id], onDelete: Cascade)
  value String
}
model BanIdentifierAlias {
  id    String @id
  banId String
  ban   Ban    @relation(fields: [banId], references: [id], onDelete: Cascade)
  value String
}
model ServerLog {
  id         String  @id
  licenseId  String
  license    License @relation(fields: [licenseId], references: [id], onDelete: Cascade)
  message    String
  playerName String?
}
model DevLogBatch {
  id        String  @id
  licenseId String
  license   License @relation(fields: [licenseId], references: [id], onDelete: Cascade)
}
`

const auth = `export const auth = betterAuth({
  emailAndPassword: {
    enabled: false,
  },
  socialProviders: {
    discord: {
      scope: ["guilds.join"],
      overrideUserInfoOnSignIn: true,
    },
  },
  plugins: [twoFactor({ allowPasswordless: true })],
  databaseHooks: {
    session: {
      create: {
        async before(session) {
          return { data: { ...session, ipAddress: null, userAgent: null } };
        },
      },
    },
  },
});
`

const csp = `const GLOBE_MAP_HOSTS = [];
export function buildContentSecurityPolicy(nonce: string, isDevelopment: boolean): string {
  const scriptSources = ["'self'", \`'nonce-\${nonce}'\`];
  if (isDevelopment) scriptSources.push("'unsafe-eval'");
  return [
    "default-src 'self'",
    \`script-src \${scriptSources.join(" ")}\`,
    \`img-src 'self' data: blob: https://cdn.discordapp.com\`,
    "font-src 'self' data:",
  ].join("; ");
}
`

const files = {
  'Panel/packages/database/prisma/schema.prisma': schema,
  'Panel/apps/server/src/auth.ts': auth,
  'Panel/apps/web/lib/content-security-policy.ts': csp,
  'Panel/packages/types/src/globe.ts': `export const GLOBE_RECENT_JOIN_WINDOW_MS = 15 * 60_000;\nexport type GlobeGeoRecord = { c: string; la: number; lo: number; t: number };\n`,
  'Panel/apps/ingress-api/src/globe-store.ts': `const GEO_HASH_TTL_SECONDS = 24 * 60 * 60;\nconst VPN_CACHE_TTL_SECONDS = 6 * 60 * 60;\nasync function record() {\n  await redis.hset(geoKey, playerLicense, JSON.stringify(record));\n  await redis.expire(geoKey, GEO_HASH_TTL_SECONDS);\n}\n`,
  'Panel/apps/server/src/routes/globe.ts': `export async function buildGlobeSnapshot() {\n  void pruneStaleGeo(licenseId, new Set(licenses));\n}\n`,
  'Panel/apps/ingress-api/src/maintenance.ts': `const RETENTION_MS = 90 * 86_400_000;\nconst DEV_LOG_RETENTION_MS = 14 * 86_400_000;\nawait Promise.all([\n  db.serverMetrics.deleteMany({}),\n  db.globalStats.deleteMany({}),\n  db.devLogBatch.deleteMany({}),\n]);\n`,
  'Panel/apps/ingress-api/src/handlers.ts': `const LIVE_PLAYERS_TTL_SECONDS = 10;
async function sync() {
  await redis.set(livePlayersKey(license.id), snapshotJson, "EX", LIVE_PLAYERS_TTL_SECONDS);
}
export async function handleUnban(license, payload) {
  cleaned = captureId ? await deleteEvidenceCapture(license.id, captureId) : false;
  const revoked = await db.ban.updateMany({
    where: { id: ban.id },
    data: { revokedAt, revokedBy: "Wails Console" },
  });
}
`,
  'Panel/apps/server/src/routes/bans.ts': `bansRouter.delete("/bans/:id", async (req, res) => {
  const cleanup = await fetch(url, { method: "DELETE" });
  await tx.ban.update({ where: { id: ban.id }, data: { revokedAt: new Date(), revokedBy: name } });
});
`,
  'Panel/apps/ingress-api/src/lib/vpn-check.ts': `const VPN_ENDPOINT = "https://blackbox.ipinfo.app/lookup/";\n`,
  'Panel/apps/server/src/lib/discord.ts': `const API = "https://discord.com/api/v10";\n`,
  'Panel/apps/ingress-api/src/drive.ts': `const API = "https://www.googleapis.com/drive/v3";\nconst TOKEN = "https://oauth2.googleapis.com/token";\n`,
  'discord-bot/src/nvidia-client.js': `const URL = "https://integrate.api.nvidia.com/v1";\n`,
  'discord-bot/src/config.js': `const config = { ai: { enabled: Boolean(nvidiaApiKey), apiKey: nvidiaApiKey } };\n`,
  'discord-bot/src/ai-support-service.js': `async handle() {\n  if (!this.config.ai.enabled || !this.nvidiaClient.configured) return;\n}\n`,
}

export const baseFiles = () => ({ ...files })

/** A policy that mentions everything the code does. `overrides` replaces single sentences by id. */
export function policyItems(overrides = {}) {
  const texts = {
    '2.1': 'No third-party scripts or fonts.',
    '2.3': 'Profile pictures come from Discord. Map tiles come from CARTO and NASA, model pictures from docs.fivem.net.',
    '3.1': 'You can only sign in with Discord.',
    '3.2': 'We store your Discord account link, username, display name, email address and avatar URL, and the Discord access and refresh tokens.',
    '5.4': 'Only the country and a blurred position are kept, for 24 hours at most.',
    '7.1': 'Discord, CARTO, NASA.',
    '7.2': 'Google Drive.',
    '7.3': 'NVIDIA.',
    '7.4': 'ipinfo.app and Steam.',
    '8.1': 'Statistics and server metrics are deleted after 90 days. Developer log batches are deleted after 14 days.',
    '8.2': 'Lifted bans stay as revoked records.',
    '8.4': 'Members, redemption keys and ticket transcripts remain after an account is deleted; old tickets and chat are kept.',
  }
  Object.assign(texts, overrides)
  const sections = new Map()
  for (const [id, text] of Object.entries(texts)) {
    const [s, i] = id.split('.').map(Number)
    if (!sections.has(s)) sections.set(s, [])
    sections.get(s)[i - 1] = text
  }
  return itemsOf([...sections].sort(([a], [b]) => a - b).map(([s, list]) => ({ title: `${s}. Section`, items: list.map((t) => t ?? '') })))
}

export const repoWith = (changes = {}) => memoryRepo({ ...files, ...changes })
/** Replaces text in one file of the base repository; the pattern has to occur. */
export function edit(path, find, replace) {
  const text = files[path]
  if (!text.includes(find)) throw new Error(`fixture ${path} has no "${find}"`)
  return { [path]: text.replace(find, replace) }
}
