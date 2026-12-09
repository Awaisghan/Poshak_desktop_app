-- CreateTable
CREATE TABLE "SalesReturn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "returnNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalSaleId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalReturnValuePaisa" BIGINT NOT NULL,
    "totalReplacementValuePaisa" BIGINT NOT NULL DEFAULT 0,
    "netDifferencePaisa" BIGINT NOT NULL,
    "settlementType" TEXT NOT NULL,
    "cashRefundPaisa" BIGINT NOT NULL DEFAULT 0,
    "cashReceivedPaisa" BIGINT NOT NULL DEFAULT 0,
    "changeReturnedPaisa" BIGINT NOT NULL DEFAULT 0,
    "knownReturnedCogsPaisa" BIGINT NOT NULL DEFAULT 0,
    "unknownReturnedCostUnits" INTEGER NOT NULL DEFAULT 0,
    "knownReplacementCogsPaisa" BIGINT NOT NULL DEFAULT 0,
    "unknownReplacementCostUnits" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "notes" TEXT,
    "processedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SalesReturn_originalSaleId_fkey" FOREIGN KEY ("originalSaleId") REFERENCES "Sale" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesReturn_type_check" CHECK ("type" IN ('RETURN', 'EXCHANGE')),
    CONSTRAINT "SalesReturn_status_check" CHECK ("status" IN ('COMPLETED')),
    CONSTRAINT "SalesReturn_amounts_check" CHECK (
        "totalReturnValuePaisa" >= 0
        AND "totalReplacementValuePaisa" >= 0
        AND "netDifferencePaisa" = "totalReplacementValuePaisa" - "totalReturnValuePaisa"
    ),
    CONSTRAINT "SalesReturn_cost_check" CHECK (
        "knownReturnedCogsPaisa" >= 0
        AND "unknownReturnedCostUnits" >= 0
        AND "knownReplacementCogsPaisa" >= 0
        AND "unknownReplacementCostUnits" >= 0
    ),
    CONSTRAINT "SalesReturn_settlement_check" CHECK (
        ("settlementType" = 'CASH_REFUND' AND "netDifferencePaisa" < 0 AND "cashRefundPaisa" = -"netDifferencePaisa" AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("settlementType" = 'CASH_ADDITIONAL_PAYMENT' AND "netDifferencePaisa" > 0 AND "cashRefundPaisa" = 0 AND "cashReceivedPaisa" >= "netDifferencePaisa" AND "changeReturnedPaisa" = "cashReceivedPaisa" - "netDifferencePaisa")
        OR ("settlementType" = 'EVEN_EXCHANGE' AND "type" = 'EXCHANGE' AND "netDifferencePaisa" = 0 AND "cashRefundPaisa" = 0 AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("settlementType" = 'NO_CASH_MOVEMENT' AND "type" = 'RETURN' AND "netDifferencePaisa" = 0 AND "cashRefundPaisa" = 0 AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
    ),
    CONSTRAINT "SalesReturn_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "SalesReturn_reason_check" CHECK (length(trim("reason")) > 0)
);

-- CreateTable
CREATE TABLE "SalesReturnItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "salesReturnId" TEXT NOT NULL,
    "originalSaleItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "condition" TEXT NOT NULL,
    "refundAmountPaisa" BIGINT NOT NULL,
    "knownCostRestoredPaisa" BIGINT NOT NULL DEFAULT 0,
    "unknownCostRestoredUnits" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "SalesReturnItem_salesReturnId_fkey" FOREIGN KEY ("salesReturnId") REFERENCES "SalesReturn" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesReturnItem_originalSaleItemId_fkey" FOREIGN KEY ("originalSaleItemId") REFERENCES "SaleItem" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesReturnItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesReturnItem_amounts_check" CHECK (
        "quantity" > 0
        AND "condition" IN ('SALEABLE', 'DAMAGED', 'DEFECTIVE')
        AND "refundAmountPaisa" >= 0
        AND "knownCostRestoredPaisa" >= 0
        AND "unknownCostRestoredUnits" >= 0
    )
);

-- CreateTable
CREATE TABLE "SalesReturnCostAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "salesReturnItemId" TEXT NOT NULL,
    "originalCostSliceId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "originalBatchId" TEXT NOT NULL,
    "originalMovementId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "costStatus" TEXT NOT NULL,
    "unitCostPaisa" BIGINT,
    "restockBatchId" TEXT,
    "restockMovementId" TEXT,
    "damagedStockRecordId" TEXT,
    CONSTRAINT "SalesReturnCostAllocation_salesReturnItemId_variantId_fkey" FOREIGN KEY ("salesReturnItemId", "variantId") REFERENCES "SalesReturnItem" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesReturnCostAllocation_originalCostSliceId_variantId_originalBatchId_originalMovementId_fkey" FOREIGN KEY ("originalCostSliceId", "variantId", "originalBatchId", "originalMovementId") REFERENCES "SaleItemCostSlice" ("id", "variantId", "batchId", "movementId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesReturnCostAllocation_restockBatchId_variantId_fkey" FOREIGN KEY ("restockBatchId", "variantId") REFERENCES "StockBatch" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesReturnCostAllocation_restockMovementId_restockBatchId_variantId_fkey" FOREIGN KEY ("restockMovementId", "restockBatchId", "variantId") REFERENCES "StockMovement" ("id", "batchId", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesReturnCostAllocation_damagedStockRecordId_variantId_fkey" FOREIGN KEY ("damagedStockRecordId", "variantId") REFERENCES "DamagedStockRecord" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesReturnCostAllocation_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "SalesReturnCostAllocation_cost_check" CHECK (
        ("costStatus" = 'KNOWN' AND "unitCostPaisa" IS NOT NULL AND "unitCostPaisa" >= 0)
        OR ("costStatus" = 'UNKNOWN' AND "unitCostPaisa" IS NULL)
    ),
    CONSTRAINT "SalesReturnCostAllocation_target_check" CHECK (
        ("restockBatchId" IS NOT NULL AND "restockMovementId" IS NOT NULL AND "damagedStockRecordId" IS NULL)
        OR ("restockBatchId" IS NULL AND "restockMovementId" IS NULL AND "damagedStockRecordId" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "SalesReturnSettlement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "salesReturnId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "settlementAmountPaisa" BIGINT NOT NULL,
    "cashTenderedPaisa" BIGINT NOT NULL DEFAULT 0,
    "changeReturnedPaisa" BIGINT NOT NULL DEFAULT 0,
    "settledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    CONSTRAINT "SalesReturnSettlement_salesReturnId_fkey" FOREIGN KEY ("salesReturnId") REFERENCES "SalesReturn" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesReturnSettlement_amounts_check" CHECK (
        ("direction" = 'OUTBOUND_REFUND' AND "method" = 'CASH' AND "settlementAmountPaisa" > 0 AND "cashTenderedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("direction" = 'INBOUND_PAYMENT' AND "method" = 'CASH' AND "settlementAmountPaisa" > 0 AND "cashTenderedPaisa" >= "settlementAmountPaisa" AND "changeReturnedPaisa" = "cashTenderedPaisa" - "settlementAmountPaisa")
        OR ("direction" = 'NONE' AND "method" = 'NONE' AND "settlementAmountPaisa" = 0 AND "cashTenderedPaisa" = 0 AND "changeReturnedPaisa" = 0)
    )
);

-- CreateTable
CREATE TABLE "SalesExchangeItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "salesReturnId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "skuSnapshot" TEXT NOT NULL,
    "productNameSnapshot" TEXT NOT NULL,
    "sizeSnapshot" TEXT NOT NULL,
    "colorSnapshot" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPricePaisa" BIGINT NOT NULL,
    "discountPaisa" BIGINT NOT NULL DEFAULT 0,
    "lineTotalPaisa" BIGINT NOT NULL,
    "knownCogsPaisa" BIGINT NOT NULL,
    "unknownCostUnits" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "SalesExchangeItem_salesReturnId_fkey" FOREIGN KEY ("salesReturnId") REFERENCES "SalesReturn" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesExchangeItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesExchangeItem_amounts_check" CHECK (
        "quantity" > 0
        AND "unitPricePaisa" >= 0
        AND "discountPaisa" >= 0
        AND "discountPaisa" <= ("quantity" * "unitPricePaisa")
        AND "lineTotalPaisa" = ("quantity" * "unitPricePaisa") - "discountPaisa"
        AND "knownCogsPaisa" >= 0
        AND "unknownCostUnits" >= 0
    )
);

-- CreateTable
CREATE TABLE "SalesExchangeItemCostSlice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "exchangeItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "costStatus" TEXT NOT NULL,
    "unitCostPaisa" BIGINT,
    CONSTRAINT "SalesExchangeItemCostSlice_exchangeItemId_variantId_fkey" FOREIGN KEY ("exchangeItemId", "variantId") REFERENCES "SalesExchangeItem" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesExchangeItemCostSlice_batchId_variantId_fkey" FOREIGN KEY ("batchId", "variantId") REFERENCES "StockBatch" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesExchangeItemCostSlice_movementId_batchId_variantId_fkey" FOREIGN KEY ("movementId", "batchId", "variantId") REFERENCES "StockMovement" ("id", "batchId", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesExchangeItemCostSlice_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "SalesExchangeItemCostSlice_cost_check" CHECK (
        ("costStatus" = 'KNOWN' AND "unitCostPaisa" IS NOT NULL AND "unitCostPaisa" >= 0)
        OR ("costStatus" = 'UNKNOWN' AND "unitCostPaisa" IS NULL)
    )
);

-- CreateTable
CREATE TABLE "DamagedStockRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "salesReturnItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "condition" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "knownCostPaisa" BIGINT NOT NULL DEFAULT 0,
    "unknownCostUnits" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'QUARANTINED',
    "notes" TEXT,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DamagedStockRecord_salesReturnItemId_fkey" FOREIGN KEY ("salesReturnItemId") REFERENCES "SalesReturnItem" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DamagedStockRecord_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DamagedStockRecord_fields_check" CHECK (
        "condition" IN ('DAMAGED', 'DEFECTIVE')
        AND "quantity" > 0
        AND "knownCostPaisa" >= 0
        AND "unknownCostUnits" >= 0
        AND "status" IN ('QUARANTINED', 'WRITTEN_OFF', 'RETURNED_TO_SUPPLIER')
    )
);

-- CreateTable
CREATE TABLE "DamagedStockTransition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "damagedStockRecordId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "transitionedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DamagedStockTransition_damagedStockRecordId_fkey" FOREIGN KEY ("damagedStockRecordId") REFERENCES "DamagedStockRecord" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DamagedStockTransition_fields_check" CHECK (
        ("fromStatus" IS NULL OR "fromStatus" IN ('QUARANTINED', 'WRITTEN_OFF', 'RETURNED_TO_SUPPLIER'))
        AND "toStatus" IN ('QUARANTINED', 'WRITTEN_OFF', 'RETURNED_TO_SUPPLIER')
        AND length(trim("reason")) > 0
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "SalesReturn_returnNo_key" ON "SalesReturn"("returnNo");

-- CreateIndex
CREATE UNIQUE INDEX "SalesReturn_clientRequestId_key" ON "SalesReturn"("clientRequestId");

-- CreateIndex
CREATE INDEX "SalesReturn_originalSaleId_processedAt_id_idx" ON "SalesReturn"("originalSaleId", "processedAt", "id");

-- CreateIndex
CREATE INDEX "SalesReturn_processedAt_id_idx" ON "SalesReturn"("processedAt", "id");

-- CreateIndex
CREATE INDEX "SalesReturnItem_salesReturnId_idx" ON "SalesReturnItem"("salesReturnId");

-- CreateIndex
CREATE INDEX "SalesReturnItem_originalSaleItemId_idx" ON "SalesReturnItem"("originalSaleItemId");

-- CreateIndex
CREATE INDEX "SalesReturnItem_variantId_idx" ON "SalesReturnItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesReturnItem_id_variantId_key" ON "SalesReturnItem"("id", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesReturnCostAllocation_restockMovementId_key" ON "SalesReturnCostAllocation"("restockMovementId");

-- CreateIndex
CREATE INDEX "SalesReturnCostAllocation_salesReturnItemId_idx" ON "SalesReturnCostAllocation"("salesReturnItemId");

-- CreateIndex
CREATE INDEX "SalesReturnCostAllocation_originalCostSliceId_idx" ON "SalesReturnCostAllocation"("originalCostSliceId");

-- CreateIndex
CREATE INDEX "SalesReturnCostAllocation_damagedStockRecordId_idx" ON "SalesReturnCostAllocation"("damagedStockRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesReturnCostAllocation_restockMovementId_restockBatchId_variantId_key" ON "SalesReturnCostAllocation"("restockMovementId", "restockBatchId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesReturnSettlement_salesReturnId_key" ON "SalesReturnSettlement"("salesReturnId");

-- CreateIndex
CREATE INDEX "SalesExchangeItem_salesReturnId_sortOrder_id_idx" ON "SalesExchangeItem"("salesReturnId", "sortOrder", "id");

-- CreateIndex
CREATE INDEX "SalesExchangeItem_variantId_idx" ON "SalesExchangeItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesExchangeItem_id_variantId_key" ON "SalesExchangeItem"("id", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesExchangeItemCostSlice_movementId_key" ON "SalesExchangeItemCostSlice"("movementId");

-- CreateIndex
CREATE INDEX "SalesExchangeItemCostSlice_exchangeItemId_idx" ON "SalesExchangeItemCostSlice"("exchangeItemId");

-- CreateIndex
CREATE INDEX "SalesExchangeItemCostSlice_batchId_idx" ON "SalesExchangeItemCostSlice"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesExchangeItemCostSlice_movementId_batchId_variantId_key" ON "SalesExchangeItemCostSlice"("movementId", "batchId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "DamagedStockRecord_salesReturnItemId_key" ON "DamagedStockRecord"("salesReturnItemId");

-- CreateIndex
CREATE INDEX "DamagedStockRecord_variantId_condition_status_idx" ON "DamagedStockRecord"("variantId", "condition", "status");

-- CreateIndex
CREATE INDEX "DamagedStockRecord_status_createdAt_id_idx" ON "DamagedStockRecord"("status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DamagedStockRecord_id_variantId_key" ON "DamagedStockRecord"("id", "variantId");

-- CreateIndex
CREATE INDEX "DamagedStockTransition_damagedStockRecordId_transitionedAt_id_idx" ON "DamagedStockTransition"("damagedStockRecordId", "transitionedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SaleItemCostSlice_id_variantId_batchId_movementId_key" ON "SaleItemCostSlice"("id", "variantId", "batchId", "movementId");

-- Seed DocumentSequence row idempotently
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('SALES_RETURN', 0);

-- Historical Record Protection Triggers: SalesReturn
CREATE TRIGGER "SalesReturn_prevent_update"
BEFORE UPDATE ON "SalesReturn"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturn records are immutable');
END;

CREATE TRIGGER "SalesReturn_prevent_delete"
BEFORE DELETE ON "SalesReturn"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturn records cannot be deleted');
END;

-- Historical Record Protection Triggers: SalesReturnItem
CREATE TRIGGER "SalesReturnItem_prevent_update"
BEFORE UPDATE ON "SalesReturnItem"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnItem records are immutable');
END;

CREATE TRIGGER "SalesReturnItem_prevent_delete"
BEFORE DELETE ON "SalesReturnItem"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnItem records cannot be deleted');
END;

-- Historical Record Protection Triggers: SalesReturnCostAllocation
CREATE TRIGGER "SalesReturnCostAllocation_prevent_update"
BEFORE UPDATE ON "SalesReturnCostAllocation"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnCostAllocation records are immutable');
END;

CREATE TRIGGER "SalesReturnCostAllocation_prevent_delete"
BEFORE DELETE ON "SalesReturnCostAllocation"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnCostAllocation records cannot be deleted');
END;

-- Historical Record Protection & Reconciliation Triggers: SalesReturnSettlement
CREATE TRIGGER "SalesReturnSettlement_reconcile_header"
BEFORE INSERT ON "SalesReturnSettlement"
WHEN NOT EXISTS (
    SELECT 1 FROM "SalesReturn" sr
    WHERE sr."id" = NEW."salesReturnId"
      AND (
          (
              sr."settlementType" = 'CASH_REFUND'
              AND NEW."direction" = 'OUTBOUND_REFUND'
              AND NEW."method" = 'CASH'
              AND NEW."settlementAmountPaisa" = sr."cashRefundPaisa"
              AND NEW."cashTenderedPaisa" = 0
              AND NEW."changeReturnedPaisa" = 0
          )
          OR (
              sr."settlementType" = 'CASH_ADDITIONAL_PAYMENT'
              AND NEW."direction" = 'INBOUND_PAYMENT'
              AND NEW."method" = 'CASH'
              AND NEW."settlementAmountPaisa" = sr."netDifferencePaisa"
              AND NEW."cashTenderedPaisa" = sr."cashReceivedPaisa"
              AND NEW."changeReturnedPaisa" = sr."changeReturnedPaisa"
          )
          OR (
              sr."settlementType" IN ('EVEN_EXCHANGE', 'NO_CASH_MOVEMENT')
              AND NEW."direction" = 'NONE'
              AND NEW."method" = 'NONE'
              AND NEW."settlementAmountPaisa" = 0
              AND NEW."cashTenderedPaisa" = 0
              AND NEW."changeReturnedPaisa" = 0
          )
      )
)
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnSettlement does not reconcile with SalesReturn header');
END;

CREATE TRIGGER "SalesReturnSettlement_prevent_update"
BEFORE UPDATE ON "SalesReturnSettlement"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnSettlement records are immutable');
END;

CREATE TRIGGER "SalesReturnSettlement_prevent_delete"
BEFORE DELETE ON "SalesReturnSettlement"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturnSettlement records cannot be deleted');
END;

-- Historical Record Protection Triggers: SalesExchangeItem
CREATE TRIGGER "SalesExchangeItem_prevent_update"
BEFORE UPDATE ON "SalesExchangeItem"
BEGIN
    SELECT RAISE(ABORT, 'SalesExchangeItem records are immutable');
END;

CREATE TRIGGER "SalesExchangeItem_prevent_delete"
BEFORE DELETE ON "SalesExchangeItem"
BEGIN
    SELECT RAISE(ABORT, 'SalesExchangeItem records cannot be deleted');
END;

-- Historical Record Protection Triggers: SalesExchangeItemCostSlice
CREATE TRIGGER "SalesExchangeItemCostSlice_prevent_update"
BEFORE UPDATE ON "SalesExchangeItemCostSlice"
BEGIN
    SELECT RAISE(ABORT, 'SalesExchangeItemCostSlice records are immutable');
END;

CREATE TRIGGER "SalesExchangeItemCostSlice_prevent_delete"
BEFORE DELETE ON "SalesExchangeItemCostSlice"
BEGIN
    SELECT RAISE(ABORT, 'SalesExchangeItemCostSlice records cannot be deleted');
END;

-- Lifecycle & Immutability Triggers: DamagedStockRecord
CREATE TRIGGER "DamagedStockRecord_restrict_update"
BEFORE UPDATE ON "DamagedStockRecord"
WHEN NOT (
    OLD."status" = 'QUARANTINED'
    AND NEW."status" IN ('WRITTEN_OFF', 'RETURNED_TO_SUPPLIER')
    AND NEW."id" = OLD."id"
    AND NEW."salesReturnItemId" = OLD."salesReturnItemId"
    AND NEW."variantId" = OLD."variantId"
    AND NEW."condition" = OLD."condition"
    AND NEW."quantity" = OLD."quantity"
    AND NEW."knownCostPaisa" = OLD."knownCostPaisa"
    AND NEW."unknownCostUnits" = OLD."unknownCostUnits"
    AND NEW."actorId" = OLD."actorId"
    AND NEW."actorName" = OLD."actorName"
    AND NEW."createdAt" = OLD."createdAt"
)
BEGIN
    SELECT RAISE(ABORT, 'DamagedStockRecord can only transition from QUARANTINED to WRITTEN_OFF or RETURNED_TO_SUPPLIER');
END;

CREATE TRIGGER "DamagedStockRecord_prevent_delete"
BEFORE DELETE ON "DamagedStockRecord"
BEGIN
    SELECT RAISE(ABORT, 'DamagedStockRecord records cannot be deleted');
END;

-- Historical Record Protection Triggers: DamagedStockTransition
CREATE TRIGGER "DamagedStockTransition_prevent_update"
BEFORE UPDATE ON "DamagedStockTransition"
BEGIN
    SELECT RAISE(ABORT, 'DamagedStockTransition records are immutable');
END;

CREATE TRIGGER "DamagedStockTransition_prevent_delete"
BEFORE DELETE ON "DamagedStockTransition"
BEGIN
    SELECT RAISE(ABORT, 'DamagedStockTransition records cannot be deleted');
END;
