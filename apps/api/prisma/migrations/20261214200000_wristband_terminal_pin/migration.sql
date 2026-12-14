-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "wristbandKeyHash" TEXT,
ALTER COLUMN "tenantId" SET DEFAULT current_setting('app.tenant_id');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "pinFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pinHash" TEXT,
ADD COLUMN     "pinLockedUntil" TIMESTAMP(3),
ALTER COLUMN "tenantId" SET DEFAULT current_setting('app.tenant_id');

-- CreateIndex
CREATE UNIQUE INDEX "Unit_wristbandKeyHash_key" ON "Unit"("wristbandKeyHash");


