-- AlterEnum
ALTER TYPE "WristbandTxType" ADD VALUE 'RELEASE';

-- CreateTable
CREATE TABLE "WristbandShift" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT current_setting('app.tenant_id'),
    "unitId" TEXT NOT NULL,
    "from" TIMESTAMP(3) NOT NULL,
    "to" TIMESTAMP(3) NOT NULL,
    "totals" JSONB NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WristbandShift_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WristbandShift_tenantId_unitId_to_idx" ON "WristbandShift"("tenantId", "unitId", "to");

-- AddForeignKey
ALTER TABLE "WristbandShift" ADD CONSTRAINT "WristbandShift_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WristbandShift" ADD CONSTRAINT "WristbandShift_tenantId_unitId_fkey" FOREIGN KEY ("tenantId", "unitId") REFERENCES "Unit"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
