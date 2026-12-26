ALTER TABLE "accounts" ADD COLUMN "ai_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "ai_classified" boolean DEFAULT false NOT NULL;