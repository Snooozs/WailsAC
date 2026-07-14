/*
  Warnings:

  - You are about to drop the column `ingressSecretHash` on the `licenses` table. All the data in the column will be lost.
  - Added the required column `ingressSecretEncrypted` to the `licenses` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "licenses" DROP COLUMN "ingressSecretHash",
ADD COLUMN     "ingressSecretEncrypted" TEXT NOT NULL;
