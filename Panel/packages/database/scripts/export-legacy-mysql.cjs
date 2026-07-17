const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const clientPath = process.argv[2];
const outputPath = process.argv[3];
if (!clientPath || !outputPath) {
  throw new Error("usage: node export-legacy-mysql.cjs <legacy-prisma-client> <output.json>");
}

const { PrismaClient } = require(path.resolve(clientPath));
const db = new PrismaClient();

function decryptValue(encoded, hexKey) {
  const key = Buffer.from(hexKey, "hex");
  const [ivB64, encryptedB64, tagB64] = encoded.split(":");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return decipher.update(Buffer.from(encryptedB64, "base64"), undefined, "utf8") + decipher.final("utf8");
}

async function main() {
  const encryptionKey = process.env.AUTH_ENCRYPTION_KEY;
  if (!encryptionKey) throw new Error("AUTH_ENCRYPTION_KEY is missing");

  const [
    users, accounts, licenses, members, players, bans, serverInfos, serverMetrics,
    globalStats, serverLogs, versions, chatMessages, tickets, ticketMessages, discounts,
  ] = await Promise.all([
    db.user.findMany(),
    db.account.findMany(),
    db.license.findMany({ include: { serverInfo: true } }),
    db.member.findMany(),
    db.player.findMany(),
    db.ban.findMany({ include: { identifiers: true } }),
    db.serverInfo.findMany(),
    db.serverMetrics.findMany(),
    db.globalStats.findMany(),
    db.serverLog.findMany(),
    db.version.findMany(),
    db.chatMessage.findMany(),
    db.ticket.findMany(),
    db.ticketMessage.findMany(),
    db.discount.findMany(),
  ]);

  const exportedUsers = users.map((user) => {
    const accountKey = decryptValue(user.keyEncrypted, encryptionKey).toUpperCase();
    const { keyEncrypted, ...safeUser } = user;
    return {
      ...safeUser,
      legacyKeyLookupHash: crypto.createHash("sha256").update(accountKey).digest("hex"),
    };
  });

  const payload = {
    format: 1,
    exportedAt: new Date().toISOString(),
    users: exportedUsers,
    accounts: accounts.map(({ accessToken, refreshToken, idToken, ...account }) => account),
    licenses,
    members,
    players,
    bans,
    serverInfos,
    serverMetrics,
    globalStats,
    serverLogs,
    versions,
    chatMessages,
    tickets,
    ticketMessages,
    discounts,
  };

  await fs.writeFile(outputPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
  await fs.chmod(outputPath, 0o600);
  console.log(JSON.stringify({
    users: users.length,
    licenses: licenses.length,
    players: players.length,
    bans: bans.length,
    versions: versions.length,
  }));
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
