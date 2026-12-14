-- CreateEnum
CREATE TYPE "WristbandStatus" AS ENUM ('FREE', 'ACTIVE', 'BLOCKED');

-- CreateEnum
CREATE TYPE "WristbandTxType" AS ENUM ('TOPUP', 'CHARGE', 'VOID', 'REFUND', 'TRANSFER');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "wristbandVatPct" DECIMAL(5,2);

-- CreateTable
CREATE TABLE "Wristband" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT current_setting('app.tenant_id'),
    "code" TEXT NOT NULL,
    "status" "WristbandStatus" NOT NULL DEFAULT 'FREE',
    "holderName" TEXT,
    "phone" TEXT,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wristband_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WristbandTx" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT current_setting('app.tenant_id'),
    "wristbandId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "type" "WristbandTxType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "paymentMethodId" TEXT,
    "clientRef" TEXT,
    "items" JSONB,
    "voidedById" TEXT,
    "holderName" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WristbandTx_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Wristband_tenantId_code_key" ON "Wristband"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Wristband_tenantId_id_key" ON "Wristband"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WristbandTx_voidedById_key" ON "WristbandTx"("voidedById");

-- CreateIndex
CREATE INDEX "WristbandTx_tenantId_wristbandId_createdAt_idx" ON "WristbandTx"("tenantId", "wristbandId", "createdAt");

-- CreateIndex
CREATE INDEX "WristbandTx_tenantId_unitId_createdAt_idx" ON "WristbandTx"("tenantId", "unitId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WristbandTx_tenantId_clientRef_key" ON "WristbandTx"("tenantId", "clientRef");

-- AddForeignKey
ALTER TABLE "Wristband" ADD CONSTRAINT "Wristband_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WristbandTx" ADD CONSTRAINT "WristbandTx_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WristbandTx" ADD CONSTRAINT "WristbandTx_tenantId_wristbandId_fkey" FOREIGN KEY ("tenantId", "wristbandId") REFERENCES "Wristband"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WristbandTx" ADD CONSTRAINT "WristbandTx_tenantId_unitId_fkey" FOREIGN KEY ("tenantId", "unitId") REFERENCES "Unit"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WristbandTx" ADD CONSTRAINT "WristbandTx_tenantId_paymentMethodId_fkey" FOREIGN KEY ("tenantId", "paymentMethodId") REFERENCES "PaymentMethod"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Tenants existentes: permissões das pulseiras para Administrador/Gerente/Caixa e novo perfil base Bar.
INSERT INTO "Permission" ("id", "code") VALUES
  (gen_random_uuid()::text, 'wristbands.charge'),
  (gen_random_uuid()::text, 'wristbands.manage')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "Role" ("id", "tenantId", "name", "isSystem", "updatedAt")
SELECT gen_random_uuid()::text, t."id", 'Bar', true, now() FROM "Tenant" t
ON CONFLICT ("tenantId", "name") DO NOTHING;

INSERT INTO "_PermissionToRole" ("A", "B")
SELECT p."id", r."id" FROM "Role" r, "Permission" p
WHERE r."isSystem" AND (
  (p."code" IN ('wristbands.charge', 'wristbands.manage') AND r."name" IN ('Administrador', 'Gerente', 'Caixa'))
  OR (p."code" = 'wristbands.charge' AND r."name" = 'Bar')
)
ON CONFLICT DO NOTHING;
