-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN "lowStockThreshold" INTEGER CHECK ("lowStockThreshold" IS NULL OR "lowStockThreshold" >= 0);

-- CreateTable
CREATE TABLE "OpeningStockImport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "fileName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "importKind" TEXT NOT NULL,
    "totalRows" INTEGER NOT NULL,
    "totalUnits" INTEGER NOT NULL,
    "knownCostTotalPaisa" BIGINT NOT NULL,
    "unknownCostUnits" INTEGER NOT NULL,
    "reason" TEXT,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OpeningStockImport_importKind_check" CHECK ("importKind" IN ('INITIAL', 'EXCEPTIONAL_SUPPLEMENT')),
    CONSTRAINT "OpeningStockImport_totals_check" CHECK ("totalRows" > 0 AND "totalUnits" > 0 AND "knownCostTotalPaisa" >= 0 AND "unknownCostUnits" >= 0)
);

-- CreateTable
CREATE TABLE "StockBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "variantId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceRef" TEXT,
    "importBatchId" TEXT,
    "receivedQty" INTEGER NOT NULL,
    "remainingQty" INTEGER NOT NULL,
    "costStatus" TEXT NOT NULL,
    "costPerUnitPaisa" BIGINT,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StockBatch_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StockBatch_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "OpeningStockImport" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StockBatch_qty_check" CHECK ("receivedQty" > 0 AND "remainingQty" >= 0 AND "remainingQty" <= "receivedQty"),
    CONSTRAINT "StockBatch_sourceType_check" CHECK ("sourceType" IN ('OPENING_STOCK', 'STOCK_RECEIVED', 'ADJUSTMENT_IN', 'RETURN_RESTOCK')),
    CONSTRAINT "StockBatch_cost_check" CHECK (("costStatus" = 'KNOWN' AND "costPerUnitPaisa" IS NOT NULL AND "costPerUnitPaisa" >= 0) OR ("costStatus" = 'UNKNOWN' AND "costPerUnitPaisa" IS NULL))
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "variantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "movementType" TEXT NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "costStatus" TEXT NOT NULL,
    "unitCostPaisa" BIGINT,
    "reason" TEXT NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StockMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StockMovement_batchId_variantId_fkey" FOREIGN KEY ("batchId", "variantId") REFERENCES "StockBatch" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "StockMovement_qty_check" CHECK ("quantityDelta" != 0),
    CONSTRAINT "StockMovement_type_sign_check" CHECK (
        ("movementType" IN ('OPENING_STOCK', 'STOCK_RECEIVED', 'STOCK_ADJUSTMENT_IN') AND "quantityDelta" > 0)
        OR ("movementType" IN ('STOCK_ADJUSTMENT_OUT', 'STOCK_OUT') AND "quantityDelta" < 0)
    ),
    CONSTRAINT "StockMovement_cost_check" CHECK (("costStatus" = 'KNOWN' AND "unitCostPaisa" IS NOT NULL AND "unitCostPaisa" >= 0) OR ("costStatus" = 'UNKNOWN' AND "unitCostPaisa" IS NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX "OpeningStockImport_fileSha256_key" ON "OpeningStockImport"("fileSha256");

-- CreateIndex
CREATE INDEX "OpeningStockImport_createdAt_id_idx" ON "OpeningStockImport"("createdAt", "id");

-- CreateIndex
CREATE INDEX "StockBatch_variantId_remainingQty_receivedAt_id_idx" ON "StockBatch"("variantId", "remainingQty", "receivedAt", "id");

-- CreateIndex
CREATE INDEX "StockBatch_importBatchId_idx" ON "StockBatch"("importBatchId");

-- CreateIndex
CREATE INDEX "StockBatch_receivedAt_id_idx" ON "StockBatch"("receivedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "StockBatch_id_variantId_key" ON "StockBatch"("id", "variantId");

-- CreateIndex
CREATE INDEX "StockMovement_variantId_createdAt_id_idx" ON "StockMovement"("variantId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "StockMovement_batchId_createdAt_id_idx" ON "StockMovement"("batchId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "StockMovement_movementType_createdAt_id_idx" ON "StockMovement"("movementType", "createdAt", "id");

-- CreateIndex
CREATE INDEX "StockMovement_createdAt_id_idx" ON "StockMovement"("createdAt", "id");

-- ImmutabilityTrigger: prevent reassigning StockBatch.variantId after creation
CREATE TRIGGER "StockBatch_immutable_variantId"
BEFORE UPDATE OF "variantId" ON "StockBatch"
WHEN NEW."variantId" != OLD."variantId"
BEGIN
    SELECT RAISE(ABORT, 'StockBatch variantId is immutable and cannot be modified');
END;

-- ImmutabilityTriggers: prevent updating or deleting historical StockMovement rows
CREATE TRIGGER "StockMovement_prevent_update"
BEFORE UPDATE ON "StockMovement"
BEGIN
    SELECT RAISE(ABORT, 'StockMovement ledger is immutable and cannot be updated');
END;

CREATE TRIGGER "StockMovement_prevent_delete"
BEFORE DELETE ON "StockMovement"
BEGIN
    SELECT RAISE(ABORT, 'StockMovement ledger is immutable and cannot be deleted');
END;
