-- license-access.ts checks "is this user a member of ANY license" via members: { some: { userId
-- / discordId } } on every authenticated request. Without these, that's a full table scan over
-- every Member row in the system, not just this user's.
CREATE INDEX "members_userId_idx" ON "members"("userId");

CREATE INDEX "members_discordId_idx" ON "members"("discordId");
