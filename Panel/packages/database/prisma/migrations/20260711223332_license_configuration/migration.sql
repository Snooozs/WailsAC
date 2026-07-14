-- AlterTable
ALTER TABLE "licenses" ADD COLUMN     "configuration" JSONB NOT NULL DEFAULT '{}';
