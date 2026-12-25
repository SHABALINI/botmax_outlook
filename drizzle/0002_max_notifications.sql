CREATE TABLE "link_requests" (
	"max_id" text PRIMARY KEY NOT NULL,
	"digest" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"account_id" uuid,
	"confirmation" text,
	CONSTRAINT "link_requests_digest_unique" UNIQUE("digest"),
	CONSTRAINT "link_requests_confirmation_unique" UNIQUE("confirmation")
);
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "notifications_enabled" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "link_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "attempt_window" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "sync_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "sync_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "needs_login" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "delivery_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "link_requests" ADD CONSTRAINT "link_requests_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;