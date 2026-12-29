-- Fechamento de palpites (#690, ADR 0075): W.O., última consulta de resultado e motivo da
-- anulação. IF NOT EXISTS: o DB de preview da Vercel é compartilhado entre branches.
ALTER TABLE "bet_leg_outcomes" ADD COLUMN IF NOT EXISTS "void_reason" text;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN IF NOT EXISTS "awarded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN IF NOT EXISTS "result_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN IF NOT EXISTS "result_answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "palpite_outcomes" ADD COLUMN IF NOT EXISTS "void_reason" text;--> statement-breakpoint
ALTER TABLE "prediction_outcomes" ADD COLUMN IF NOT EXISTS "void_reason" text;