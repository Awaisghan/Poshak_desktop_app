-- Phase 4B: Supplier Accounts, Payables, Payments & Purchase Returns
-- Additive migration preserving all existing data, tables, constraints, and triggers.

-- 1. Add supplierCode column to Supplier and deterministically backfill existing suppliers
ALTER TABLE "Supplier" ADD COLUMN "supplierCode" TEXT;

WITH ordered_suppliers AS (
    SELECT "id", ROW_NUMBER() OVER (ORDER BY "createdAt" ASC, "id" ASC) AS rn
    FROM "Supplier"
    WHERE "supplierCode" IS NULL
)
UPDATE "Supplier"
SET "supplierCode" = 'SUP-' || printf('%06d', (SELECT rn FROM ordered_suppliers WHERE ordered_suppliers."id" = "Supplier"."id"))
WHERE "supplierCode" IS NULL;

CREATE UNIQUE INDEX "Supplier_supplierCode_key" ON "Supplier"("supplierCode");
CREATE INDEX "Supplier_phone_idx" ON "Supplier"("phone");

-- 2. Add composite unique indexes on PurchaseInvoice and PurchaseInvoiceItem for composite FKs
CREATE UNIQUE INDEX "PurchaseInvoice_id_supplierId_key" ON "PurchaseInvoice"("id", "supplierId");
CREATE UNIQUE INDEX "PurchaseInvoiceItem_id_purchaseInvoiceId_variantId_key" ON "PurchaseInvoiceItem"("id", "purchaseInvoiceId", "variantId");

-- 3. Create Phase 4B Supplier Financial & Purchase Return Tables

CREATE TABLE "SupplierPayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paymentNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "supplierId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "amountPaisa" BIGINT NOT NULL,
    "unallocatedPaisa" BIGINT NOT NULL,
    "referenceNo" TEXT,
    "notes" TEXT,
    "paidAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierPayment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierPayment_type_check" CHECK ("type" IN ('INVOICE_PAYMENT', 'ADVANCE')),
    CONSTRAINT "SupplierPayment_method_check" CHECK ("method" IN ('CASH', 'BANK_TRANSFER', 'CHEQUE')),
    CONSTRAINT "SupplierPayment_amount_check" CHECK ("amountPaisa" > 0),
    CONSTRAINT "SupplierPayment_unallocated_check" CHECK ("unallocatedPaisa" >= 0 AND "unallocatedPaisa" <= "amountPaisa"),
    CONSTRAINT "SupplierPayment_advance_unallocated_check" CHECK ("type" != 'ADVANCE' OR "unallocatedPaisa" = "amountPaisa")
);

CREATE TABLE "SupplierPaymentAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "supplierPaymentId" TEXT NOT NULL,
    "purchaseInvoiceId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "allocatedPaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierPaymentAllocation_supplierPaymentId_supplierId_fkey" FOREIGN KEY ("supplierPaymentId", "supplierId") REFERENCES "SupplierPayment" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierPaymentAllocation_purchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("purchaseInvoiceId", "supplierId") REFERENCES "PurchaseInvoice" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierPaymentAllocation_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierPaymentAllocation_allocated_check" CHECK ("allocatedPaisa" > 0)
);

CREATE TABLE "SupplierPaymentReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reversalNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalPaymentId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "reversalAmountPaisa" BIGINT NOT NULL,
    "unallocatedReversedPaisa" BIGINT NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "reversedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierPaymentReversal_originalPaymentId_supplierId_fkey" FOREIGN KEY ("originalPaymentId", "supplierId") REFERENCES "SupplierPayment" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierPaymentReversal_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierPaymentReversal_amount_check" CHECK ("reversalAmountPaisa" > 0),
    CONSTRAINT "SupplierPaymentReversal_unallocated_check" CHECK ("unallocatedReversedPaisa" >= 0 AND "unallocatedReversedPaisa" <= "reversalAmountPaisa"),
    CONSTRAINT "SupplierPaymentReversal_reason_check" CHECK (length(trim("reason")) > 0)
);

CREATE TABLE "SupplierPaymentAllocationReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paymentReversalId" TEXT NOT NULL,
    "originalAllocationId" TEXT NOT NULL,
    "originalPaymentId" TEXT NOT NULL,
    "purchaseInvoiceId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "reversedPaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierPaymentAllocationReversal_paymentReversalId_originalPaymentId_supplierId_fkey" FOREIGN KEY ("paymentReversalId", "originalPaymentId", "supplierId") REFERENCES "SupplierPaymentReversal" ("id", "originalPaymentId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierPaymentAllocationReversal_originalAllocationId_originalPaymentId_purchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("originalAllocationId", "originalPaymentId", "purchaseInvoiceId", "supplierId") REFERENCES "SupplierPaymentAllocation" ("id", "supplierPaymentId", "purchaseInvoiceId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierPaymentAllocationReversal_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierPaymentAllocationReversal_reversed_check" CHECK ("reversedPaisa" > 0)
);

CREATE TABLE "PurchaseReturn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "returnNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalPurchaseInvoiceId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalReturnValuePaisa" BIGINT NOT NULL,
    "supplierCreditPaisa" BIGINT NOT NULL,
    "cashRefundPaisa" BIGINT NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "notes" TEXT,
    "returnedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseReturn_originalPurchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("originalPurchaseInvoiceId", "supplierId") REFERENCES "PurchaseInvoice" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturn_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseReturn_status_check" CHECK ("status" IN ('COMPLETED')),
    CONSTRAINT "PurchaseReturn_amounts_check" CHECK (
        "totalReturnValuePaisa" > 0
        AND "supplierCreditPaisa" >= 0
        AND "cashRefundPaisa" >= 0
        AND "supplierCreditPaisa" + "cashRefundPaisa" = "totalReturnValuePaisa"
    ),
    CONSTRAINT "PurchaseReturn_reason_check" CHECK (length(trim("reason")) > 0)
);

CREATE TABLE "PurchaseReturnItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseReturnId" TEXT NOT NULL,
    "originalPurchaseInvoiceId" TEXT NOT NULL,
    "originalPurchaseItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCostPaisa" BIGINT NOT NULL,
    "lineReturnValuePaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseReturnItem_purchaseReturnId_originalPurchaseInvoiceId_fkey" FOREIGN KEY ("purchaseReturnId", "originalPurchaseInvoiceId") REFERENCES "PurchaseReturn" ("id", "originalPurchaseInvoiceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturnItem_originalPurchaseItemId_originalPurchaseInvoiceId_variantId_fkey" FOREIGN KEY ("originalPurchaseItemId", "originalPurchaseInvoiceId", "variantId") REFERENCES "PurchaseInvoiceItem" ("id", "purchaseInvoiceId", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturnItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseReturnItem_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "PurchaseReturnItem_cost_check" CHECK ("unitCostPaisa" >= 0 AND "lineReturnValuePaisa" >= 0)
);

CREATE TABLE "PurchaseReturnBatchMovement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseReturnItemId" TEXT NOT NULL,
    "originalPurchaseItemId" TEXT NOT NULL,
    "stockBatchId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "stockMovementId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCostPaisa" BIGINT NOT NULL,
    "totalCostPaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseReturnBatchMovement_purchaseReturnItemId_originalPurchaseItemId_variantId_fkey" FOREIGN KEY ("purchaseReturnItemId", "originalPurchaseItemId", "variantId") REFERENCES "PurchaseReturnItem" ("id", "originalPurchaseItemId", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturnBatchMovement_originalPurchaseItemId_stockBatchId_fkey" FOREIGN KEY ("originalPurchaseItemId", "stockBatchId") REFERENCES "PurchaseInvoiceItemBatch" ("purchaseInvoiceItemId", "stockBatchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturnBatchMovement_stockBatchId_variantId_fkey" FOREIGN KEY ("stockBatchId", "variantId") REFERENCES "StockBatch" ("id", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturnBatchMovement_stockMovementId_stockBatchId_variantId_fkey" FOREIGN KEY ("stockMovementId", "stockBatchId", "variantId") REFERENCES "StockMovement" ("id", "batchId", "variantId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PurchaseReturnBatchMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseReturnBatchMovement_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "PurchaseReturnBatchMovement_cost_check" CHECK ("unitCostPaisa" >= 0 AND "totalCostPaisa" >= 0)
);

CREATE TABLE "PurchaseReturnSettlement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseReturnId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "amountPaisa" BIGINT NOT NULL,
    "referenceNo" TEXT,
    "settledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseReturnSettlement_purchaseReturnId_fkey" FOREIGN KEY ("purchaseReturnId") REFERENCES "PurchaseReturn" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseReturnSettlement_direction_method_check" CHECK (
        ("direction" = 'CASH_REFUND_RECEIVED' AND "method" IN ('CASH', 'BANK_TRANSFER', 'CHEQUE'))
        OR ("direction" = 'SUPPLIER_CREDIT' AND "method" = 'SUPPLIER_ACCOUNT')
    ),
    CONSTRAINT "PurchaseReturnSettlement_amount_check" CHECK ("amountPaisa" > 0)
);

CREATE TABLE "SupplierReturnCreditAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "purchaseReturnId" TEXT NOT NULL,
    "sourcePurchaseInvoiceId" TEXT NOT NULL,
    "targetPurchaseInvoiceId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "allocatedPaisa" BIGINT NOT NULL,
    "allocatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierReturnCreditAllocation_purchaseReturnId_sourcePurchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("purchaseReturnId", "sourcePurchaseInvoiceId", "supplierId") REFERENCES "PurchaseReturn" ("id", "originalPurchaseInvoiceId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierReturnCreditAllocation_targetPurchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("targetPurchaseInvoiceId", "supplierId") REFERENCES "PurchaseInvoice" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierReturnCreditAllocation_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierReturnCreditAllocation_allocated_check" CHECK ("allocatedPaisa" > 0)
);

CREATE TABLE "SupplierReturnCreditAllocationReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalAllocationId" TEXT NOT NULL,
    "purchaseReturnId" TEXT NOT NULL,
    "targetPurchaseInvoiceId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "reversedPaisa" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "reversedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierReturnCreditAllocationReversal_originalAllocationId_purchaseReturnId_targetPurchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("originalAllocationId", "purchaseReturnId", "targetPurchaseInvoiceId", "supplierId") REFERENCES "SupplierReturnCreditAllocation" ("id", "purchaseReturnId", "targetPurchaseInvoiceId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierReturnCreditAllocationReversal_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierReturnCreditAllocationReversal_reversed_check" CHECK ("reversedPaisa" > 0),
    CONSTRAINT "SupplierReturnCreditAllocationReversal_reason_check" CHECK (length(trim("reason")) > 0)
);

CREATE TABLE "SupplierAdvanceApplication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "supplierId" TEXT NOT NULL,
    "sourcePaymentId" TEXT NOT NULL,
    "targetPurchaseInvoiceId" TEXT NOT NULL,
    "appliedPaisa" BIGINT NOT NULL,
    "appliedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierAdvanceApplication_sourcePaymentId_supplierId_fkey" FOREIGN KEY ("sourcePaymentId", "supplierId") REFERENCES "SupplierPayment" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierAdvanceApplication_targetPurchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("targetPurchaseInvoiceId", "supplierId") REFERENCES "PurchaseInvoice" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierAdvanceApplication_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierAdvanceApplication_applied_check" CHECK ("appliedPaisa" > 0)
);

CREATE TABLE "SupplierAdvanceApplicationReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalApplicationId" TEXT NOT NULL,
    "sourcePaymentId" TEXT NOT NULL,
    "targetPurchaseInvoiceId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "reversedPaisa" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "reversedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierAdvanceApplicationReversal_originalApplicationId_sourcePaymentId_targetPurchaseInvoiceId_supplierId_fkey" FOREIGN KEY ("originalApplicationId", "sourcePaymentId", "targetPurchaseInvoiceId", "supplierId") REFERENCES "SupplierAdvanceApplication" ("id", "sourcePaymentId", "targetPurchaseInvoiceId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierAdvanceApplicationReversal_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierAdvanceApplicationReversal_reversed_check" CHECK ("reversedPaisa" > 0),
    CONSTRAINT "SupplierAdvanceApplicationReversal_reason_check" CHECK (length(trim("reason")) > 0)
);

CREATE TABLE "SupplierAdvanceRefund" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "refundNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "supplierId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourcePaymentId" TEXT,
    "sourceReturnId" TEXT,
    "amountPaisa" BIGINT NOT NULL,
    "method" TEXT NOT NULL,
    "referenceNo" TEXT,
    "reason" TEXT NOT NULL,
    "refundedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierAdvanceRefund_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierAdvanceRefund_sourcePaymentId_supplierId_fkey" FOREIGN KEY ("sourcePaymentId", "supplierId") REFERENCES "SupplierPayment" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierAdvanceRefund_sourceReturnId_supplierId_fkey" FOREIGN KEY ("sourceReturnId", "supplierId") REFERENCES "PurchaseReturn" ("id", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SupplierAdvanceRefund_source_check" CHECK (
        ("sourceType" = 'PAYMENT' AND "sourcePaymentId" IS NOT NULL AND "sourceReturnId" IS NULL)
        OR ("sourceType" = 'RETURN_CREDIT' AND "sourceReturnId" IS NOT NULL AND "sourcePaymentId" IS NULL)
    ),
    CONSTRAINT "SupplierAdvanceRefund_amount_check" CHECK ("amountPaisa" > 0),
    CONSTRAINT "SupplierAdvanceRefund_method_check" CHECK ("method" IN ('CASH', 'BANK_TRANSFER', 'CHEQUE')),
    CONSTRAINT "SupplierAdvanceRefund_reason_check" CHECK (length(trim("reason")) > 0)
);

CREATE TABLE "SupplierLedgerEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "supplierId" TEXT NOT NULL,
    "entryType" TEXT NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "debitPaisa" BIGINT NOT NULL DEFAULT 0,
    "creditPaisa" BIGINT NOT NULL DEFAULT 0,
    "runningPayablePaisa" BIGINT NOT NULL,
    "description" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierLedgerEntry_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SupplierLedgerEntry_entryType_check" CHECK ("entryType" IN ('PURCHASE_INVOICE', 'PURCHASE_VOID', 'SUPPLIER_PAYMENT', 'PAYMENT_REVERSAL', 'PURCHASE_RETURN_CREDIT', 'ADVANCE_REFUND')),
    CONSTRAINT "SupplierLedgerEntry_amounts_check" CHECK (
        "debitPaisa" >= 0
        AND "creditPaisa" >= 0
        AND (("debitPaisa" > 0 AND "creditPaisa" = 0) OR ("debitPaisa" = 0 AND "creditPaisa" > 0))
    ),
    CONSTRAINT "SupplierLedgerEntry_description_check" CHECK (length(trim("description")) > 0)
);

-- 4. Indexes & Unique Constraints

CREATE UNIQUE INDEX "SupplierPayment_paymentNo_key" ON "SupplierPayment"("paymentNo");
CREATE UNIQUE INDEX "SupplierPayment_clientRequestId_key" ON "SupplierPayment"("clientRequestId");
CREATE INDEX "SupplierPayment_supplierId_paidAt_id_idx" ON "SupplierPayment"("supplierId", "paidAt", "id");
CREATE INDEX "SupplierPayment_paidAt_id_idx" ON "SupplierPayment"("paidAt", "id");
CREATE UNIQUE INDEX "SupplierPayment_id_supplierId_key" ON "SupplierPayment"("id", "supplierId");

CREATE INDEX "SupplierPaymentAllocation_supplierPaymentId_idx" ON "SupplierPaymentAllocation"("supplierPaymentId");
CREATE INDEX "SupplierPaymentAllocation_purchaseInvoiceId_idx" ON "SupplierPaymentAllocation"("purchaseInvoiceId");
CREATE INDEX "SupplierPaymentAllocation_supplierId_idx" ON "SupplierPaymentAllocation"("supplierId");
CREATE UNIQUE INDEX "SupplierPaymentAllocation_id_supplierPaymentId_purchaseInvoiceId_supplierId_key" ON "SupplierPaymentAllocation"("id", "supplierPaymentId", "purchaseInvoiceId", "supplierId");

CREATE UNIQUE INDEX "SupplierPaymentReversal_reversalNo_key" ON "SupplierPaymentReversal"("reversalNo");
CREATE UNIQUE INDEX "SupplierPaymentReversal_clientRequestId_key" ON "SupplierPaymentReversal"("clientRequestId");
CREATE INDEX "SupplierPaymentReversal_originalPaymentId_idx" ON "SupplierPaymentReversal"("originalPaymentId");
CREATE INDEX "SupplierPaymentReversal_supplierId_reversedAt_id_idx" ON "SupplierPaymentReversal"("supplierId", "reversedAt", "id");
CREATE UNIQUE INDEX "SupplierPaymentReversal_id_originalPaymentId_supplierId_key" ON "SupplierPaymentReversal"("id", "originalPaymentId", "supplierId");

CREATE INDEX "SupplierPaymentAllocationReversal_paymentReversalId_idx" ON "SupplierPaymentAllocationReversal"("paymentReversalId");
CREATE INDEX "SupplierPaymentAllocationReversal_originalAllocationId_idx" ON "SupplierPaymentAllocationReversal"("originalAllocationId");
CREATE INDEX "SupplierPaymentAllocationReversal_purchaseInvoiceId_idx" ON "SupplierPaymentAllocationReversal"("purchaseInvoiceId");

CREATE UNIQUE INDEX "PurchaseReturn_returnNo_key" ON "PurchaseReturn"("returnNo");
CREATE UNIQUE INDEX "PurchaseReturn_clientRequestId_key" ON "PurchaseReturn"("clientRequestId");
CREATE INDEX "PurchaseReturn_originalPurchaseInvoiceId_idx" ON "PurchaseReturn"("originalPurchaseInvoiceId");
CREATE INDEX "PurchaseReturn_supplierId_returnedAt_id_idx" ON "PurchaseReturn"("supplierId", "returnedAt", "id");
CREATE INDEX "PurchaseReturn_returnedAt_id_idx" ON "PurchaseReturn"("returnedAt", "id");
CREATE UNIQUE INDEX "PurchaseReturn_id_supplierId_key" ON "PurchaseReturn"("id", "supplierId");
CREATE UNIQUE INDEX "PurchaseReturn_id_originalPurchaseInvoiceId_key" ON "PurchaseReturn"("id", "originalPurchaseInvoiceId");
CREATE UNIQUE INDEX "PurchaseReturn_id_originalPurchaseInvoiceId_supplierId_key" ON "PurchaseReturn"("id", "originalPurchaseInvoiceId", "supplierId");

CREATE INDEX "PurchaseReturnItem_purchaseReturnId_idx" ON "PurchaseReturnItem"("purchaseReturnId");
CREATE INDEX "PurchaseReturnItem_originalPurchaseItemId_idx" ON "PurchaseReturnItem"("originalPurchaseItemId");
CREATE INDEX "PurchaseReturnItem_variantId_idx" ON "PurchaseReturnItem"("variantId");
CREATE UNIQUE INDEX "PurchaseReturnItem_id_originalPurchaseItemId_variantId_key" ON "PurchaseReturnItem"("id", "originalPurchaseItemId", "variantId");

CREATE UNIQUE INDEX "PurchaseReturnBatchMovement_stockMovementId_key" ON "PurchaseReturnBatchMovement"("stockMovementId");
CREATE INDEX "PurchaseReturnBatchMovement_purchaseReturnItemId_idx" ON "PurchaseReturnBatchMovement"("purchaseReturnItemId");
CREATE INDEX "PurchaseReturnBatchMovement_stockBatchId_idx" ON "PurchaseReturnBatchMovement"("stockBatchId");
CREATE INDEX "PurchaseReturnBatchMovement_variantId_idx" ON "PurchaseReturnBatchMovement"("variantId");
CREATE UNIQUE INDEX "PurchaseReturnBatchMovement_stockMovementId_stockBatchId_variantId_key" ON "PurchaseReturnBatchMovement"("stockMovementId", "stockBatchId", "variantId");

CREATE INDEX "PurchaseReturnSettlement_purchaseReturnId_idx" ON "PurchaseReturnSettlement"("purchaseReturnId");
CREATE INDEX "PurchaseReturnSettlement_settledAt_id_idx" ON "PurchaseReturnSettlement"("settledAt", "id");
CREATE UNIQUE INDEX "PurchaseReturnSettlement_purchaseReturnId_direction_method_key" ON "PurchaseReturnSettlement"("purchaseReturnId", "direction", "method");

CREATE UNIQUE INDEX "SupplierReturnCreditAllocation_clientRequestId_key" ON "SupplierReturnCreditAllocation"("clientRequestId");
CREATE INDEX "SupplierReturnCreditAllocation_purchaseReturnId_idx" ON "SupplierReturnCreditAllocation"("purchaseReturnId");
CREATE INDEX "SupplierReturnCreditAllocation_targetPurchaseInvoiceId_idx" ON "SupplierReturnCreditAllocation"("targetPurchaseInvoiceId");
CREATE INDEX "SupplierReturnCreditAllocation_supplierId_allocatedAt_id_idx" ON "SupplierReturnCreditAllocation"("supplierId", "allocatedAt", "id");
CREATE UNIQUE INDEX "SupplierReturnCreditAllocation_id_purchaseReturnId_targetPurchaseInvoiceId_supplierId_key" ON "SupplierReturnCreditAllocation"("id", "purchaseReturnId", "targetPurchaseInvoiceId", "supplierId");

CREATE UNIQUE INDEX "SupplierReturnCreditAllocationReversal_clientRequestId_key" ON "SupplierReturnCreditAllocationReversal"("clientRequestId");
CREATE INDEX "SupplierReturnCreditAllocationReversal_originalAllocationId_idx" ON "SupplierReturnCreditAllocationReversal"("originalAllocationId");
CREATE INDEX "SupplierReturnCreditAllocationReversal_purchaseReturnId_idx" ON "SupplierReturnCreditAllocationReversal"("purchaseReturnId");
CREATE INDEX "SupplierReturnCreditAllocationReversal_supplierId_reversedAt_id_idx" ON "SupplierReturnCreditAllocationReversal"("supplierId", "reversedAt", "id");

CREATE UNIQUE INDEX "SupplierAdvanceApplication_clientRequestId_key" ON "SupplierAdvanceApplication"("clientRequestId");
CREATE INDEX "SupplierAdvanceApplication_sourcePaymentId_idx" ON "SupplierAdvanceApplication"("sourcePaymentId");
CREATE INDEX "SupplierAdvanceApplication_targetPurchaseInvoiceId_idx" ON "SupplierAdvanceApplication"("targetPurchaseInvoiceId");
CREATE INDEX "SupplierAdvanceApplication_supplierId_appliedAt_id_idx" ON "SupplierAdvanceApplication"("supplierId", "appliedAt", "id");
CREATE UNIQUE INDEX "SupplierAdvanceApplication_id_sourcePaymentId_targetPurchaseInvoiceId_supplierId_key" ON "SupplierAdvanceApplication"("id", "sourcePaymentId", "targetPurchaseInvoiceId", "supplierId");

CREATE UNIQUE INDEX "SupplierAdvanceApplicationReversal_clientRequestId_key" ON "SupplierAdvanceApplicationReversal"("clientRequestId");
CREATE INDEX "SupplierAdvanceApplicationReversal_originalApplicationId_idx" ON "SupplierAdvanceApplicationReversal"("originalApplicationId");
CREATE INDEX "SupplierAdvanceApplicationReversal_supplierId_reversedAt_id_idx" ON "SupplierAdvanceApplicationReversal"("supplierId", "reversedAt", "id");

CREATE UNIQUE INDEX "SupplierAdvanceRefund_refundNo_key" ON "SupplierAdvanceRefund"("refundNo");
CREATE UNIQUE INDEX "SupplierAdvanceRefund_clientRequestId_key" ON "SupplierAdvanceRefund"("clientRequestId");
CREATE INDEX "SupplierAdvanceRefund_supplierId_refundedAt_id_idx" ON "SupplierAdvanceRefund"("supplierId", "refundedAt", "id");
CREATE INDEX "SupplierAdvanceRefund_sourcePaymentId_idx" ON "SupplierAdvanceRefund"("sourcePaymentId");
CREATE INDEX "SupplierAdvanceRefund_sourceReturnId_idx" ON "SupplierAdvanceRefund"("sourceReturnId");

CREATE INDEX "SupplierLedgerEntry_supplierId_occurredAt_id_idx" ON "SupplierLedgerEntry"("supplierId", "occurredAt", "id");
CREATE INDEX "SupplierLedgerEntry_referenceType_referenceId_idx" ON "SupplierLedgerEntry"("referenceType", "referenceId");

-- 5. Seed DocumentSequence rows for Phase 4B
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue")
VALUES ('SUPPLIER_CODE', (SELECT COUNT(*) FROM "Supplier"));

INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES
    ('SUPPLIER_PAYMENT', 0),
    ('SUPPLIER_PAYMENT_REVERSAL', 0),
    ('PURCHASE_RETURN', 0),
    ('SUPPLIER_ADVANCE_REFUND', 0);

-- 6. Historical Confirmed Purchase Invoice Ledger Backfill
-- Excludes DRAFT and VOIDED invoices; orders deterministically by (supplierId, COALESCE(confirmedAt, createdAt), id).
WITH confirmed_invoices AS (
    SELECT
        "id",
        "invoiceNo",
        "supplierId",
        "grandTotalPaisa",
        COALESCE("confirmedAt", "createdAt") AS "effectiveOccurredAt",
        "actorId",
        "actorName",
        SUM("grandTotalPaisa") OVER (
            PARTITION BY "supplierId"
            ORDER BY COALESCE("confirmedAt", "createdAt") ASC, "id" ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS "runningPayablePaisa"
    FROM "PurchaseInvoice"
    WHERE "status" = 'CONFIRMED'
      AND "grandTotalPaisa" > 0
)
INSERT INTO "SupplierLedgerEntry" (
    "id",
    "supplierId",
    "entryType",
    "referenceType",
    "referenceId",
    "debitPaisa",
    "creditPaisa",
    "runningPayablePaisa",
    "description",
    "occurredAt",
    "actorId",
    "actorName",
    "createdAt"
)
SELECT
    'backfill_pi_' || "id",
    "supplierId",
    'PURCHASE_INVOICE',
    'PurchaseInvoice',
    "id",
    0,
    "grandTotalPaisa",
    "runningPayablePaisa",
    'Historical purchase invoice ' || COALESCE("invoiceNo", "id"),
    "effectiveOccurredAt",
    "actorId",
    "actorName",
    "effectiveOccurredAt"
FROM confirmed_invoices
ORDER BY "supplierId" ASC, "effectiveOccurredAt" ASC, "id" ASC;

-- 7. PurchaseReturnSettlement Header Reconciliation Trigger
CREATE TRIGGER "PurchaseReturnSettlement_reconcile_header"
BEFORE INSERT ON "PurchaseReturnSettlement"
FOR EACH ROW
BEGIN
    SELECT CASE
        WHEN NEW."direction" = 'CASH_REFUND_RECEIVED' AND NOT EXISTS (
            SELECT 1 FROM "PurchaseReturn" pr
            WHERE pr."id" = NEW."purchaseReturnId"
              AND pr."cashRefundPaisa" > 0
              AND pr."cashRefundPaisa" = NEW."amountPaisa"
        ) THEN RAISE(ABORT, 'PurchaseReturnSettlement cash refund must match PurchaseReturn.cashRefundPaisa')
        WHEN NEW."direction" = 'SUPPLIER_CREDIT' AND NOT EXISTS (
            SELECT 1 FROM "PurchaseReturn" pr
            WHERE pr."id" = NEW."purchaseReturnId"
              AND pr."supplierCreditPaisa" > 0
              AND pr."supplierCreditPaisa" = NEW."amountPaisa"
        ) THEN RAISE(ABORT, 'PurchaseReturnSettlement supplier credit must match PurchaseReturn.supplierCreditPaisa')
    END;
END;

-- 8. Immutability Triggers on All 14 Phase 4B Financial Tables

CREATE TRIGGER "SupplierPayment_prevent_update"
BEFORE UPDATE ON "SupplierPayment"
BEGIN SELECT RAISE(ABORT, 'SupplierPayment records are immutable'); END;

CREATE TRIGGER "SupplierPayment_prevent_delete"
BEFORE DELETE ON "SupplierPayment"
BEGIN SELECT RAISE(ABORT, 'SupplierPayment records are immutable'); END;

CREATE TRIGGER "SupplierPaymentAllocation_prevent_update"
BEFORE UPDATE ON "SupplierPaymentAllocation"
BEGIN SELECT RAISE(ABORT, 'SupplierPaymentAllocation records are immutable'); END;

CREATE TRIGGER "SupplierPaymentAllocation_prevent_delete"
BEFORE DELETE ON "SupplierPaymentAllocation"
BEGIN SELECT RAISE(ABORT, 'SupplierPaymentAllocation records are immutable'); END;

CREATE TRIGGER "SupplierPaymentReversal_prevent_update"
BEFORE UPDATE ON "SupplierPaymentReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierPaymentReversal records are immutable'); END;

CREATE TRIGGER "SupplierPaymentReversal_prevent_delete"
BEFORE DELETE ON "SupplierPaymentReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierPaymentReversal records are immutable'); END;

CREATE TRIGGER "SupplierPaymentAllocationReversal_prevent_update"
BEFORE UPDATE ON "SupplierPaymentAllocationReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierPaymentAllocationReversal records are immutable'); END;

CREATE TRIGGER "SupplierPaymentAllocationReversal_prevent_delete"
BEFORE DELETE ON "SupplierPaymentAllocationReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierPaymentAllocationReversal records are immutable'); END;

CREATE TRIGGER "PurchaseReturn_prevent_update"
BEFORE UPDATE ON "PurchaseReturn"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturn records are immutable'); END;

CREATE TRIGGER "PurchaseReturn_prevent_delete"
BEFORE DELETE ON "PurchaseReturn"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturn records are immutable'); END;

CREATE TRIGGER "PurchaseReturnItem_prevent_update"
BEFORE UPDATE ON "PurchaseReturnItem"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturnItem records are immutable'); END;

CREATE TRIGGER "PurchaseReturnItem_prevent_delete"
BEFORE DELETE ON "PurchaseReturnItem"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturnItem records are immutable'); END;

CREATE TRIGGER "PurchaseReturnBatchMovement_prevent_update"
BEFORE UPDATE ON "PurchaseReturnBatchMovement"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturnBatchMovement records are immutable'); END;

CREATE TRIGGER "PurchaseReturnBatchMovement_prevent_delete"
BEFORE DELETE ON "PurchaseReturnBatchMovement"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturnBatchMovement records are immutable'); END;

CREATE TRIGGER "PurchaseReturnSettlement_prevent_update"
BEFORE UPDATE ON "PurchaseReturnSettlement"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturnSettlement records are immutable'); END;

CREATE TRIGGER "PurchaseReturnSettlement_prevent_delete"
BEFORE DELETE ON "PurchaseReturnSettlement"
BEGIN SELECT RAISE(ABORT, 'PurchaseReturnSettlement records are immutable'); END;

CREATE TRIGGER "SupplierReturnCreditAllocation_prevent_update"
BEFORE UPDATE ON "SupplierReturnCreditAllocation"
BEGIN SELECT RAISE(ABORT, 'SupplierReturnCreditAllocation records are immutable'); END;

CREATE TRIGGER "SupplierReturnCreditAllocation_prevent_delete"
BEFORE DELETE ON "SupplierReturnCreditAllocation"
BEGIN SELECT RAISE(ABORT, 'SupplierReturnCreditAllocation records are immutable'); END;

CREATE TRIGGER "SupplierReturnCreditAllocationReversal_prevent_update"
BEFORE UPDATE ON "SupplierReturnCreditAllocationReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierReturnCreditAllocationReversal records are immutable'); END;

CREATE TRIGGER "SupplierReturnCreditAllocationReversal_prevent_delete"
BEFORE DELETE ON "SupplierReturnCreditAllocationReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierReturnCreditAllocationReversal records are immutable'); END;

CREATE TRIGGER "SupplierAdvanceApplication_prevent_update"
BEFORE UPDATE ON "SupplierAdvanceApplication"
BEGIN SELECT RAISE(ABORT, 'SupplierAdvanceApplication records are immutable'); END;

CREATE TRIGGER "SupplierAdvanceApplication_prevent_delete"
BEFORE DELETE ON "SupplierAdvanceApplication"
BEGIN SELECT RAISE(ABORT, 'SupplierAdvanceApplication records are immutable'); END;

CREATE TRIGGER "SupplierAdvanceApplicationReversal_prevent_update"
BEFORE UPDATE ON "SupplierAdvanceApplicationReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierAdvanceApplicationReversal records are immutable'); END;

CREATE TRIGGER "SupplierAdvanceApplicationReversal_prevent_delete"
BEFORE DELETE ON "SupplierAdvanceApplicationReversal"
BEGIN SELECT RAISE(ABORT, 'SupplierAdvanceApplicationReversal records are immutable'); END;

CREATE TRIGGER "SupplierAdvanceRefund_prevent_update"
BEFORE UPDATE ON "SupplierAdvanceRefund"
BEGIN SELECT RAISE(ABORT, 'SupplierAdvanceRefund records are immutable'); END;

CREATE TRIGGER "SupplierAdvanceRefund_prevent_delete"
BEFORE DELETE ON "SupplierAdvanceRefund"
BEGIN SELECT RAISE(ABORT, 'SupplierAdvanceRefund records are immutable'); END;

CREATE TRIGGER "SupplierLedgerEntry_prevent_update"
BEFORE UPDATE ON "SupplierLedgerEntry"
BEGIN SELECT RAISE(ABORT, 'SupplierLedgerEntry records are immutable'); END;

CREATE TRIGGER "SupplierLedgerEntry_prevent_delete"
BEFORE DELETE ON "SupplierLedgerEntry"
BEGIN SELECT RAISE(ABORT, 'SupplierLedgerEntry records are immutable'); END;
