-- CreateTable
CREATE TABLE "DocumentSequence" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "nextValue" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Supplier_name_check" CHECK (length(trim("name")) > 0)
);

-- CreateTable
CREATE TABLE "PurchaseInvoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceNo" TEXT,
    "supplierId" TEXT NOT NULL,
    "supplierInvoiceNo" TEXT,
    "invoiceDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL,
    "subtotalPaisa" BIGINT NOT NULL,
    "itemDiscountTotalPaisa" BIGINT NOT NULL,
    "invoiceDiscountPaisa" BIGINT NOT NULL DEFAULT 0,
    "grandTotalPaisa" BIGINT NOT NULL,
    "paidPaisa" BIGINT NOT NULL DEFAULT 0,
    "paymentStatus" TEXT NOT NULL DEFAULT 'UNPAID',
    "notes" TEXT,
    "voidReason" TEXT,
    "confirmedAt" DATETIME,
    "voidedAt" DATETIME,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PurchaseInvoice_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseInvoice_status_check" CHECK ("status" IN ('DRAFT', 'CONFIRMED', 'VOIDED')),
    CONSTRAINT "PurchaseInvoice_invoiceNo_status_check" CHECK (
        ("status" = 'DRAFT' AND "invoiceNo" IS NULL AND "confirmedAt" IS NULL)
        OR ("status" IN ('CONFIRMED', 'VOIDED') AND "invoiceNo" IS NOT NULL AND "confirmedAt" IS NOT NULL)
    ),
    CONSTRAINT "PurchaseInvoice_void_fields_check" CHECK (
        ("status" != 'VOIDED' AND "voidedAt" IS NULL)
        OR ("status" = 'VOIDED' AND "voidedAt" IS NOT NULL AND length(trim(COALESCE("voidReason", ''))) > 0)
    ),
    CONSTRAINT "PurchaseInvoice_reserved_payment_check" CHECK ("paidPaisa" = 0 AND "paymentStatus" = 'UNPAID'),
    CONSTRAINT "PurchaseInvoice_amounts_check" CHECK (
        "subtotalPaisa" >= 0
        AND "itemDiscountTotalPaisa" >= 0
        AND "invoiceDiscountPaisa" >= 0
        AND "invoiceDiscountPaisa" <= "subtotalPaisa"
        AND "grandTotalPaisa" = "subtotalPaisa" - "invoiceDiscountPaisa"
    )
);

-- CreateTable
CREATE TABLE "PurchaseInvoiceItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseInvoiceId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "quantity" INTEGER NOT NULL,
    "unitCostPaisa" BIGINT NOT NULL,
    "discountPaisa" BIGINT NOT NULL DEFAULT 0,
    "lineTotalPaisa" BIGINT NOT NULL,
    CONSTRAINT "PurchaseInvoiceItem_purchaseInvoiceId_fkey" FOREIGN KEY ("purchaseInvoiceId") REFERENCES "PurchaseInvoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PurchaseInvoiceItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseInvoiceItem_amounts_check" CHECK (
        "quantity" > 0
        AND "unitCostPaisa" >= 0
        AND "discountPaisa" >= 0
        AND "discountPaisa" <= ("quantity" * "unitCostPaisa")
        AND "lineTotalPaisa" = ("quantity" * "unitCostPaisa") - "discountPaisa"
    )
);

-- CreateTable
CREATE TABLE "PurchaseInvoiceItemBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseInvoiceItemId" TEXT NOT NULL,
    "stockBatchId" TEXT NOT NULL,
    "allocatedQuantity" INTEGER NOT NULL,
    "allocatedCostPaisa" BIGINT NOT NULL,
    CONSTRAINT "PurchaseInvoiceItemBatch_purchaseInvoiceItemId_fkey" FOREIGN KEY ("purchaseInvoiceItemId") REFERENCES "PurchaseInvoiceItem" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseInvoiceItemBatch_stockBatchId_fkey" FOREIGN KEY ("stockBatchId") REFERENCES "StockBatch" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseInvoiceItemBatch_amounts_check" CHECK ("allocatedQuantity" > 0 AND "allocatedCostPaisa" >= 0)
);

-- CreateTable
CREATE TABLE "Sale" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "status" TEXT NOT NULL,
    "subtotalPaisa" BIGINT NOT NULL,
    "itemDiscountTotalPaisa" BIGINT NOT NULL,
    "invoiceDiscountPaisa" BIGINT NOT NULL DEFAULT 0,
    "grandTotalPaisa" BIGINT NOT NULL,
    "knownCogsPaisa" BIGINT NOT NULL,
    "unknownCostUnits" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "soldAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Sale_status_check" CHECK ("status" IN ('COMPLETED')),
    CONSTRAINT "Sale_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "Sale_amounts_check" CHECK (
        "subtotalPaisa" >= 0
        AND "itemDiscountTotalPaisa" >= 0
        AND "invoiceDiscountPaisa" >= 0
        AND "invoiceDiscountPaisa" <= "subtotalPaisa"
        AND "grandTotalPaisa" = "subtotalPaisa" - "invoiceDiscountPaisa"
        AND "knownCogsPaisa" >= 0
        AND "unknownCostUnits" >= 0
    )
);

-- CreateTable
CREATE TABLE "SaleItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "saleId" TEXT NOT NULL,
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
    "allocatedInvoiceDiscountPaisa" BIGINT NOT NULL DEFAULT 0,
    "finalLineNetPaisa" BIGINT NOT NULL,
    "knownCogsPaisa" BIGINT NOT NULL,
    "unknownCostUnits" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "SaleItem_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SaleItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SaleItem_amounts_check" CHECK (
        "quantity" > 0
        AND "unitPricePaisa" >= 0
        AND "discountPaisa" >= 0
        AND "discountPaisa" <= ("quantity" * "unitPricePaisa")
        AND "lineTotalPaisa" = ("quantity" * "unitPricePaisa") - "discountPaisa"
        AND "allocatedInvoiceDiscountPaisa" >= 0
        AND "allocatedInvoiceDiscountPaisa" <= "lineTotalPaisa"
        AND "finalLineNetPaisa" = "lineTotalPaisa" - "allocatedInvoiceDiscountPaisa"
        AND "knownCogsPaisa" >= 0
        AND "unknownCostUnits" >= 0
    )
);

-- CreateTable
CREATE TABLE "SaleItemCostSlice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "saleItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "costStatus" TEXT NOT NULL,
    "unitCostPaisa" BIGINT,
    CONSTRAINT "SaleItemCostSlice_saleItemId_variantId_fkey" FOREIGN KEY ("saleItemId", "variantId") REFERENCES "SaleItem" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SaleItemCostSlice_batchId_variantId_fkey" FOREIGN KEY ("batchId", "variantId") REFERENCES "StockBatch" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SaleItemCostSlice_movementId_batchId_variantId_fkey" FOREIGN KEY ("movementId", "batchId", "variantId") REFERENCES "StockMovement" ("id", "batchId", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SaleItemCostSlice_qty_cost_check" CHECK (
        "quantity" > 0
        AND (
            ("costStatus" = 'KNOWN' AND "unitCostPaisa" IS NOT NULL AND "unitCostPaisa" >= 0)
            OR ("costStatus" = 'UNKNOWN' AND "unitCostPaisa" IS NULL)
        )
    )
);

-- CreateTable
CREATE TABLE "SalePayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "saleId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "amountDuePaisa" BIGINT NOT NULL,
    "amountReceivedPaisa" BIGINT NOT NULL,
    "changeReturnedPaisa" BIGINT NOT NULL,
    "paidAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    CONSTRAINT "SalePayment_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalePayment_amounts_check" CHECK (
        "method" IN ('CASH')
        AND "status" IN ('PAID')
        AND "amountDuePaisa" >= 0
        AND "amountReceivedPaisa" >= "amountDuePaisa"
        AND "changeReturnedPaisa" = "amountReceivedPaisa" - "amountDuePaisa"
    )
);

-- CreateIndex
CREATE INDEX "Supplier_isActive_name_id_idx" ON "Supplier"("isActive", "name", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_name_lower_unique" ON "Supplier"(lower(trim("name")));

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoice_invoiceNo_key" ON "PurchaseInvoice"("invoiceNo");

-- CreateIndex
CREATE INDEX "PurchaseInvoice_supplierId_invoiceDate_id_idx" ON "PurchaseInvoice"("supplierId", "invoiceDate", "id");

-- CreateIndex
CREATE INDEX "PurchaseInvoice_status_createdAt_id_idx" ON "PurchaseInvoice"("status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoice_supplier_bill_unique"
ON "PurchaseInvoice"("supplierId", "supplierInvoiceNo")
WHERE "supplierInvoiceNo" IS NOT NULL AND "status" != 'VOIDED';

-- CreateIndex
CREATE INDEX "PurchaseInvoiceItem_purchaseInvoiceId_sortOrder_id_idx" ON "PurchaseInvoiceItem"("purchaseInvoiceId", "sortOrder", "id");

-- CreateIndex
CREATE INDEX "PurchaseInvoiceItem_variantId_idx" ON "PurchaseInvoiceItem"("variantId");

-- CreateIndex
CREATE INDEX "PurchaseInvoiceItemBatch_purchaseInvoiceItemId_idx" ON "PurchaseInvoiceItemBatch"("purchaseInvoiceItemId");

-- CreateIndex
CREATE INDEX "PurchaseInvoiceItemBatch_stockBatchId_idx" ON "PurchaseInvoiceItemBatch"("stockBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoiceItemBatch_purchaseInvoiceItemId_stockBatchId_key" ON "PurchaseInvoiceItemBatch"("purchaseInvoiceItemId", "stockBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "Sale_invoiceNo_key" ON "Sale"("invoiceNo");

-- CreateIndex
CREATE UNIQUE INDEX "Sale_clientRequestId_key" ON "Sale"("clientRequestId");

-- CreateIndex
CREATE INDEX "Sale_soldAt_id_idx" ON "Sale"("soldAt", "id");

-- CreateIndex
CREATE INDEX "Sale_createdAt_id_idx" ON "Sale"("createdAt", "id");

-- CreateIndex
CREATE INDEX "SaleItem_saleId_sortOrder_id_idx" ON "SaleItem"("saleId", "sortOrder", "id");

-- CreateIndex
CREATE INDEX "SaleItem_variantId_idx" ON "SaleItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SaleItem_id_variantId_key" ON "SaleItem"("id", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "SaleItemCostSlice_movementId_key" ON "SaleItemCostSlice"("movementId");

-- CreateIndex
CREATE INDEX "SaleItemCostSlice_saleItemId_idx" ON "SaleItemCostSlice"("saleItemId");

-- CreateIndex
CREATE INDEX "SaleItemCostSlice_batchId_idx" ON "SaleItemCostSlice"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "SaleItemCostSlice_movementId_batchId_variantId_key" ON "SaleItemCostSlice"("movementId", "batchId", "variantId");

-- CreateIndex
CREATE INDEX "SalePayment_saleId_idx" ON "SalePayment"("saleId");

-- CreateIndex
CREATE UNIQUE INDEX "StockMovement_id_batchId_variantId_key" ON "StockMovement"("id", "batchId", "variantId");

-- Seed DocumentSequence rows idempotently
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('PURCHASE_INVOICE', 0);
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('SALE_INVOICE', 0);

-- Historical Record Protection Triggers: PurchaseInvoice
CREATE TRIGGER "PurchaseInvoice_prevent_delete_non_draft"
BEFORE DELETE ON "PurchaseInvoice"
WHEN OLD."status" != 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'Only DRAFT purchase invoices can be deleted');
END;

CREATE TRIGGER "PurchaseInvoice_restrict_confirmed_update"
BEFORE UPDATE ON "PurchaseInvoice"
WHEN OLD."status" = 'CONFIRMED' AND NOT (
    NEW."status" = 'VOIDED'
    AND NEW."voidedAt" IS NOT NULL
    AND length(trim(COALESCE(NEW."voidReason", ''))) > 0
    AND NEW."id" = OLD."id"
    AND NEW."invoiceNo" = OLD."invoiceNo"
    AND NEW."supplierId" = OLD."supplierId"
    AND NEW."supplierInvoiceNo" IS OLD."supplierInvoiceNo"
    AND NEW."invoiceDate" = OLD."invoiceDate"
    AND NEW."subtotalPaisa" = OLD."subtotalPaisa"
    AND NEW."itemDiscountTotalPaisa" = OLD."itemDiscountTotalPaisa"
    AND NEW."invoiceDiscountPaisa" = OLD."invoiceDiscountPaisa"
    AND NEW."grandTotalPaisa" = OLD."grandTotalPaisa"
    AND NEW."paidPaisa" = OLD."paidPaisa"
    AND NEW."paymentStatus" = OLD."paymentStatus"
    AND NEW."notes" IS OLD."notes"
    AND NEW."confirmedAt" = OLD."confirmedAt"
    AND NEW."actorId" = OLD."actorId"
    AND NEW."actorName" = OLD."actorName"
    AND NEW."createdAt" = OLD."createdAt"
)
BEGIN
    SELECT RAISE(ABORT, 'Confirmed purchase invoices cannot be modified except for an audited VOID transition');
END;

CREATE TRIGGER "PurchaseInvoice_prevent_edit_voided"
BEFORE UPDATE ON "PurchaseInvoice"
WHEN OLD."status" = 'VOIDED'
BEGIN
    SELECT RAISE(ABORT, 'Voided purchase invoices are immutable');
END;

-- Historical Record Protection Triggers: PurchaseInvoiceItem (immutable once invoice is not DRAFT)
CREATE TRIGGER "PurchaseInvoiceItem_prevent_insert_non_draft"
BEFORE INSERT ON "PurchaseInvoiceItem"
WHEN (SELECT "status" FROM "PurchaseInvoice" WHERE "id" = NEW."purchaseInvoiceId") != 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'Cannot add items to a non-DRAFT purchase invoice');
END;

CREATE TRIGGER "PurchaseInvoiceItem_prevent_update_non_draft"
BEFORE UPDATE ON "PurchaseInvoiceItem"
WHEN (SELECT "status" FROM "PurchaseInvoice" WHERE "id" = OLD."purchaseInvoiceId") != 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'Cannot modify items of a non-DRAFT purchase invoice');
END;

CREATE TRIGGER "PurchaseInvoiceItem_prevent_delete_non_draft"
BEFORE DELETE ON "PurchaseInvoiceItem"
WHEN (SELECT "status" FROM "PurchaseInvoice" WHERE "id" = OLD."purchaseInvoiceId") != 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'Cannot delete items from a non-DRAFT purchase invoice');
END;

-- Historical Record Protection Triggers: PurchaseInvoiceItemBatch
CREATE TRIGGER "PurchaseInvoiceItemBatch_prevent_insert_non_draft"
BEFORE INSERT ON "PurchaseInvoiceItemBatch"
WHEN (
    SELECT "status"
    FROM "PurchaseInvoice" pi
    JOIN "PurchaseInvoiceItem" pii ON pii."purchaseInvoiceId" = pi."id"
    WHERE pii."id" = NEW."purchaseInvoiceItemId"
) != 'DRAFT'
BEGIN
    SELECT RAISE(ABORT, 'Batch allocations can only be created during DRAFT confirmation');
END;

CREATE TRIGGER "PurchaseInvoiceItemBatch_prevent_update"
BEFORE UPDATE ON "PurchaseInvoiceItemBatch"
BEGIN
    SELECT RAISE(ABORT, 'PurchaseInvoiceItemBatch allocations are immutable');
END;

CREATE TRIGGER "PurchaseInvoiceItemBatch_prevent_delete"
BEFORE DELETE ON "PurchaseInvoiceItemBatch"
BEGIN
    SELECT RAISE(ABORT, 'PurchaseInvoiceItemBatch allocations are immutable');
END;

-- Historical Record Protection Triggers: Completed Sales (immutable)
CREATE TRIGGER "Sale_prevent_update"
BEFORE UPDATE ON "Sale"
BEGIN
    SELECT RAISE(ABORT, 'Completed Sale records are immutable');
END;

CREATE TRIGGER "Sale_prevent_delete"
BEFORE DELETE ON "Sale"
BEGIN
    SELECT RAISE(ABORT, 'Completed Sale records cannot be deleted');
END;

CREATE TRIGGER "SaleItem_prevent_update"
BEFORE UPDATE ON "SaleItem"
BEGIN
    SELECT RAISE(ABORT, 'SaleItem records are immutable');
END;

CREATE TRIGGER "SaleItem_prevent_delete"
BEFORE DELETE ON "SaleItem"
BEGIN
    SELECT RAISE(ABORT, 'SaleItem records cannot be deleted');
END;

CREATE TRIGGER "SaleItemCostSlice_prevent_update"
BEFORE UPDATE ON "SaleItemCostSlice"
BEGIN
    SELECT RAISE(ABORT, 'SaleItemCostSlice records are immutable');
END;

CREATE TRIGGER "SaleItemCostSlice_prevent_delete"
BEFORE DELETE ON "SaleItemCostSlice"
BEGIN
    SELECT RAISE(ABORT, 'SaleItemCostSlice records cannot be deleted');
END;

CREATE TRIGGER "SalePayment_prevent_update"
BEFORE UPDATE ON "SalePayment"
BEGIN
    SELECT RAISE(ABORT, 'SalePayment records are immutable');
END;

CREATE TRIGGER "SalePayment_prevent_delete"
BEFORE DELETE ON "SalePayment"
BEGIN
    SELECT RAISE(ABORT, 'SalePayment records cannot be deleted');
END;
