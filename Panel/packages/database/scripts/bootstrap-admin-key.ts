import { writeFile, unlink } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";
import {
  deriveAccountKeyIdentity,
  generateAccountKey,
  hashPassword,
} from "@wails/crypto";

const db = new PrismaClient();

async function main() {
  const outputFile = process.argv[2];
  if (!outputFile) {
    throw new Error("Usage: bootstrap-admin-key <protected-output-file>");
  }

  const existingAdmins = await db.user.count({ where: { isAdmin: true } });
  if (existingAdmins > 0) {
    throw new Error("An admin account already exists; refusing to create another bootstrap key.");
  }

  const key = generateAccountKey();
  const identity = deriveAccountKeyIdentity(key);
  const password = await hashPassword(identity.normalizedKey);
  let userId: string | null = null;

  try {
    const user = await db.user.create({
      data: {
        username: `admin-${identity.lookupHash.slice(0, 12)}`,
        name: "Wails Admin",
        email: identity.email,
        emailVerified: true,
        isAdmin: true,
        legacyKeyLookupHash: identity.lookupHash,
        accounts: {
          create: {
            accountId: identity.email,
            providerId: "credential",
            password,
          },
        },
      },
    });
    userId = user.id;
    await writeFile(outputFile, `${identity.normalizedKey}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    console.log(`Created anonymous admin account. Account-Key written to ${outputFile}.`);
  } catch (error) {
    if (userId) await db.user.delete({ where: { id: userId } }).catch(() => undefined);
    await unlink(outputFile).catch(() => undefined);
    throw error;
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
