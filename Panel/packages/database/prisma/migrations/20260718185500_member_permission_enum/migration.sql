-- CreateEnum
CREATE TYPE "Permission" AS ENUM ('ALL', 'MANAGE_ADMINS', 'MANAGE_BANS', 'PLAYERS_LOOKUP', 'VIEW_LOGS', 'RUN_COMMANDS', 'CONFIGURATION');

-- AlterTable
-- Existing rows are always "{}" (never set to anything else - see CLAUDE.md's finding that
-- Member.permissions was never enforced or written to), so the cast is safe with no data loss.
ALTER TABLE "members" ALTER COLUMN "permissions" DROP DEFAULT;
ALTER TABLE "members" ALTER COLUMN "permissions" TYPE "Permission"[] USING ("permissions"::text[]::"Permission"[]);
ALTER TABLE "members" ALTER COLUMN "permissions" SET DEFAULT ARRAY[]::"Permission"[];
