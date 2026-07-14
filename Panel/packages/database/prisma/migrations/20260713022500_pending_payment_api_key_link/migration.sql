ALTER TABLE "pending_payments" ADD COLUMN     "apiKeyId" TEXT;

ALTER TABLE "pending_payments" ADD CONSTRAINT "pending_payments_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;
