-- CreateEnum
CREATE TYPE "EventRouteDirection" AS ENUM ('OUTGOING', 'HANDLER', 'RPC_OUTGOING', 'RPC_HANDLER');

-- CreateEnum
CREATE TYPE "EventRouteStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "licenses" ADD COLUMN     "eventRoutesRevision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "event_routes" (
    "id" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "runtime" TEXT NOT NULL,
    "direction" "EventRouteDirection" NOT NULL,
    "eventName" TEXT NOT NULL,
    "sourceFile" TEXT NOT NULL DEFAULT '',
    "sourceLine" INTEGER NOT NULL DEFAULT 0,
    "status" "EventRouteStatus" NOT NULL DEFAULT 'PENDING',
    "observedCount" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,

    CONSTRAINT "event_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_route_strict_resources" (
    "id" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "enabledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enabledById" TEXT,

    CONSTRAINT "event_route_strict_resources_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "event_routes_licenseId_status_idx" ON "event_routes"("licenseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "event_routes_licenseId_resource_runtime_direction_eventName_key" ON "event_routes"("licenseId", "resource", "runtime", "direction", "eventName", "sourceFile", "sourceLine");

-- CreateIndex
CREATE UNIQUE INDEX "event_route_strict_resources_licenseId_resource_key" ON "event_route_strict_resources"("licenseId", "resource");

-- AddForeignKey
ALTER TABLE "event_routes" ADD CONSTRAINT "event_routes_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_route_strict_resources" ADD CONSTRAINT "event_route_strict_resources_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "licenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

