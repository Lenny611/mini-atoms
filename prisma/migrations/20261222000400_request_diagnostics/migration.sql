ALTER TABLE "usage_logs" ADD COLUMN "tools_enabled" BOOLEAN;
ALTER TABLE "usage_logs" ADD COLUMN "request_chars" INTEGER;
ALTER TABLE "usage_logs" ADD COLUMN "content_type" TEXT;
ALTER TABLE "usage_logs" ADD COLUMN "content_chars" INTEGER;
ALTER TABLE "usage_logs" ADD COLUMN "recovery_strategy" TEXT;
