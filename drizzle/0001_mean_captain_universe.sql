ALTER TABLE "accounts" DROP CONSTRAINT "accounts_max_id_provider_subject_unique";--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_max_id_users_max_id_fk";
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_pkey";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "max_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
UPDATE accounts a SET user_id = u.id FROM users u WHERE u.max_id = a.max_id;--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" DROP COLUMN "max_id";--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_provider_subject_unique" UNIQUE("provider","subject");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_max_id_unique" UNIQUE("max_id");