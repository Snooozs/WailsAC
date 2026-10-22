// PROPOSED, NOT APPLIED. The body of a bot-only route that would sit next to routes/customer-discord-ids.ts in
// Panel/apps/server/src/routes/ (same shared secret, same shape). It answers one question for the Discord bot: which licenses
// are inside a notice window, and which Discord account belongs to the owner. The database is passed in, so the function can
// be run here against a fake; the route wiring (10 lines) is in PROPOSAL.md.
//
// What the response holds: license id, server name, license type, end instant, the owner's Discord id (or null). No license
// key, no server IP, no ban reason, no settings.

export const EXPIRY_LOOKAHEAD_DAYS = 14
export const EXPIRED_LOOKBACK_DAYS = 7
const DAY_MS = 86_400_000

export interface ExpiringLicense {
  licenseId: string
  serverName: string
  licenseType: string
  expiresAt: string
  /** null when the owner never signed in with Discord (or the stored id is not a snowflake): they can only be reached in the panel. */
  discordId: string | null
}

export interface ExpiringDb {
  license: {
    findMany(args: {
      where: { isBanned: boolean; expiresAt: { gte: Date; lte: Date } }
      select: { id: true; serverName: true; licenseType: true; expiresAt: true; ownerId: true }
      orderBy: { expiresAt: 'asc' }[] | { expiresAt: 'asc' }
    }): Promise<{ id: string; serverName: string; licenseType: string; expiresAt: Date | null; ownerId: string }[]>
  }
  account: {
    findMany(args: {
      where: { providerId: 'discord'; userId: { in: string[] }; user: { isBanned: boolean } }
      select: { userId: true; accountId: true; createdAt: true }
      orderBy: { createdAt: 'asc' }
    }): Promise<{ userId: string; accountId: string; createdAt: Date }[]>
  }
}

export async function expiringLicenses(db: ExpiringDb, now: Date = new Date()): Promise<ExpiringLicense[]> {
  const licenses = await db.license.findMany({
    where: { isBanned: false, expiresAt: { gte: new Date(now.getTime() - EXPIRED_LOOKBACK_DAYS * DAY_MS), lte: new Date(now.getTime() + EXPIRY_LOOKAHEAD_DAYS * DAY_MS) } },
    select: { id: true, serverName: true, licenseType: true, expiresAt: true, ownerId: true },
    orderBy: { expiresAt: 'asc' },
  })
  if (licenses.length === 0) return []
  const accounts = await db.account.findMany({
    where: { providerId: 'discord', userId: { in: [...new Set(licenses.map((license) => license.ownerId))] }, user: { isBanned: false } },
    select: { userId: true, accountId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  })
  // an owner may have linked more than one Discord account: the oldest one is the one they signed up with
  const discordByOwner = new Map<string, string>()
  for (const account of accounts) {
    if (!/^\d{16,22}$/.test(account.accountId) || discordByOwner.has(account.userId)) continue
    discordByOwner.set(account.userId, account.accountId)
  }
  // the range filter above excludes NULL, so every row has an end
  return licenses.map((license) => ({ licenseId: license.id, serverName: license.serverName, licenseType: license.licenseType, expiresAt: license.expiresAt!.toISOString(), discordId: discordByOwner.get(license.ownerId) ?? null }))
}
