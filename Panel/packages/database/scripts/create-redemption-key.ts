// Creates a one-time redemption code for a given license type. Paste the printed code into
// the Panel's "Lizenz einlösen" page (/dashboard/redeem) while logged in.
//
// Usage: npm run create-redemption-key --workspace=@wails/database -- LIFETIME [durationDays]

import { PrismaClient } from "@prisma/client";
import { generateRedemptionCode } from "@wails/crypto";

const db = new PrismaClient();

const VALID_TYPES = ["TRIAL", "BASIC", "PRO", "BUSINESS", "ENTERPRISE", "LIFETIME"] as const;
type LicenseTypeArg = (typeof VALID_TYPES)[number];

async function main() {
  const licenseType = (process.argv[2] ?? "").toUpperCase() as LicenseTypeArg;
  const durationDaysArg = process.argv[3] ? Number(process.argv[3]) : null;

  if (!VALID_TYPES.includes(licenseType)) {
    console.error(`Usage: create-redemption-key <${VALID_TYPES.join("|")}> [durationDays]`);
    process.exit(1);
  }

  const code = generateRedemptionCode();
  const key = await db.redemptionKey.create({
    data: {
      code,
      licenseType,
      durationDays: licenseType === "LIFETIME" ? null : durationDaysArg,
    },
  });

  console.log(`Created ${licenseType} redemption code: ${key.code}`);
  console.log("Paste this into /dashboard/redeem while logged in.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
