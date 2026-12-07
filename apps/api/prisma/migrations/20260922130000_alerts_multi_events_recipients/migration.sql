-- ─────────────────────────────────────────────────────────────
-- Alertas: múltiples eventos por regla + destinatarios de correo
-- ─────────────────────────────────────────────────────────────

-- 1) Preservar los eventos existentes antes de eliminar la columna `event`
ALTER TABLE "alert_rules" ADD COLUMN "events" TEXT[];

UPDATE "alert_rules" SET "events" = ARRAY["event"] WHERE "event" IS NOT NULL;
UPDATE "alert_rules" SET "events" = ARRAY[]::TEXT[] WHERE "events" IS NULL;

ALTER TABLE "alert_rules" ALTER COLUMN "events" SET NOT NULL;
ALTER TABLE "alert_rules" DROP COLUMN "event";

-- 2) Destinatarios de correo (el SMTP remitente vive en .env, no en BD)
CREATE TABLE "email_recipients" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_recipients_pkey" PRIMARY KEY ("id")
);

-- Relación implícita N:M reglas <-> destinatarios (tabla que espera Prisma)
CREATE TABLE "_AlertRuleToEmailRecipient" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL
);

CREATE UNIQUE INDEX "email_recipients_user_id_email_key" ON "email_recipients"("user_id", "email");
CREATE UNIQUE INDEX "_AlertRuleToEmailRecipient_AB_unique" ON "_AlertRuleToEmailRecipient"("A", "B");
CREATE INDEX "_AlertRuleToEmailRecipient_B_index" ON "_AlertRuleToEmailRecipient"("B");

ALTER TABLE "email_recipients" ADD CONSTRAINT "email_recipients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_AlertRuleToEmailRecipient" ADD CONSTRAINT "_AlertRuleToEmailRecipient_A_fkey" FOREIGN KEY ("A") REFERENCES "alert_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_AlertRuleToEmailRecipient" ADD CONSTRAINT "_AlertRuleToEmailRecipient_B_fkey" FOREIGN KEY ("B") REFERENCES "email_recipients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3) Migrar los destinatarios que estaban en email_configs.recipients
INSERT INTO "email_recipients" ("id", "user_id", "email", "enabled", "created_at", "updated_at")
SELECT md5(random()::text || clock_timestamp()::text), ec."user_id", btrim(r), true, now(), now()
FROM "email_configs" ec, unnest(ec."recipients") AS r
WHERE btrim(r) <> ''
ON CONFLICT ("user_id", "email") DO NOTHING;

-- 4) Eliminar la configuración SMTP en BD (ahora se gestiona en .env)
ALTER TABLE "email_configs" DROP CONSTRAINT "email_configs_user_id_fkey";
DROP TABLE "email_configs";
