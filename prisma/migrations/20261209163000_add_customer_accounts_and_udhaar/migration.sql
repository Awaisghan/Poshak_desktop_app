-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customerCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "notes" TEXT,
    "creditLimitPaisa" BIGINT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Customer_name_check" CHECK (length(trim("name")) > 0),
    CONSTRAINT "Customer_creditLimit_check" CHECK ("creditLimitPaisa" IS NULL OR "creditLimitPaisa" >= 0)
);

-- CreateTable
CREATE TABLE "CustomerPayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "receiptNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "customerId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "amountPaisa" BIGINT NOT NULL,
    "cashTenderedPaisa" BIGINT NOT NULL,
    "changeReturnedPaisa" BIGINT NOT NULL,
    "unallocatedPaisa" BIGINT NOT NULL,
    "referenceNo" TEXT,
    "notes" TEXT,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerPayment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerPayment_type_method_check" CHECK ("type" IN ('PAYMENT', 'ADVANCE_DEPOSIT') AND "method" IN ('CASH')),
    CONSTRAINT "CustomerPayment_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "CustomerPayment_amounts_check" CHECK (
        "amountPaisa" > 0
        AND "unallocatedPaisa" >= 0
        AND "unallocatedPaisa" <= "amountPaisa"
        AND "cashTenderedPaisa" >= "amountPaisa"
        AND "changeReturnedPaisa" = "cashTenderedPaisa" - "amountPaisa"
    )
);

-- CreateTable
CREATE TABLE "CustomerPaymentAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customerPaymentId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "allocatedPaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerPaymentAllocation_customerPaymentId_customerId_fkey" FOREIGN KEY ("customerPaymentId", "customerId") REFERENCES "CustomerPayment" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerPaymentAllocation_saleId_customerId_fkey" FOREIGN KEY ("saleId", "customerId") REFERENCES "Sale" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerPaymentAllocation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerPaymentAllocation_amount_check" CHECK ("allocatedPaisa" > 0)
);

-- CreateTable
CREATE TABLE "CustomerPaymentReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reversalNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalPaymentId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "reversalAmountPaisa" BIGINT NOT NULL,
    "unallocatedReversedPaisa" BIGINT NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "reversedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerPaymentReversal_originalPaymentId_customerId_fkey" FOREIGN KEY ("originalPaymentId", "customerId") REFERENCES "CustomerPayment" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerPaymentReversal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerPaymentReversal_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "CustomerPaymentReversal_amounts_check" CHECK (
        "reversalAmountPaisa" > 0
        AND "unallocatedReversedPaisa" >= 0
        AND "unallocatedReversedPaisa" <= "reversalAmountPaisa"
        AND length(trim("reason")) > 0
    )
);

-- CreateTable
CREATE TABLE "CustomerPaymentAllocationReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paymentReversalId" TEXT NOT NULL,
    "originalAllocationId" TEXT NOT NULL,
    "originalPaymentId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "reversedPaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerPaymentAllocationReversal_paymentReversalId_originalPaymentId_customerId_fkey" FOREIGN KEY ("paymentReversalId", "originalPaymentId", "customerId") REFERENCES "CustomerPaymentReversal" ("id", "originalPaymentId", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerPaymentAllocationReversal_originalAllocationId_originalPaymentId_saleId_customerId_fkey" FOREIGN KEY ("originalAllocationId", "originalPaymentId", "saleId", "customerId") REFERENCES "CustomerPaymentAllocation" ("id", "customerPaymentId", "saleId", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerPaymentAllocationReversal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerPaymentAllocationReversal_amount_check" CHECK ("reversedPaisa" > 0)
);

-- CreateTable
CREATE TABLE "CustomerReturnCreditAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "salesReturnId" TEXT NOT NULL,
    "sourceSaleId" TEXT NOT NULL,
    "targetSaleId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "allocatedPaisa" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerReturnCreditAllocation_salesReturnId_sourceSaleId_customerId_fkey" FOREIGN KEY ("salesReturnId", "sourceSaleId", "customerId") REFERENCES "SalesReturn" ("id", "originalSaleId", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerReturnCreditAllocation_targetSaleId_customerId_fkey" FOREIGN KEY ("targetSaleId", "customerId") REFERENCES "Sale" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerReturnCreditAllocation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerReturnCreditAllocation_amount_check" CHECK ("allocatedPaisa" > 0)
);

-- CreateTable
CREATE TABLE "CustomerReturnCreditAllocationReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalAllocationId" TEXT NOT NULL,
    "salesReturnId" TEXT NOT NULL,
    "targetSaleId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "reversedPaisa" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "reversedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerReturnCreditAllocationReversal_originalAllocationId_salesReturnId_targetSaleId_customerId_fkey" FOREIGN KEY ("originalAllocationId", "salesReturnId", "targetSaleId", "customerId") REFERENCES "CustomerReturnCreditAllocation" ("id", "salesReturnId", "targetSaleId", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerReturnCreditAllocationReversal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerReturnCreditAllocationReversal_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "CustomerReturnCreditAllocationReversal_amount_check" CHECK ("reversedPaisa" > 0 AND length(trim("reason")) > 0)
);

-- CreateTable
CREATE TABLE "CustomerAdvanceApplication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "customerId" TEXT NOT NULL,
    "sourcePaymentId" TEXT NOT NULL,
    "targetSaleId" TEXT NOT NULL,
    "appliedPaisa" BIGINT NOT NULL,
    "appliedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerAdvanceApplication_sourcePaymentId_customerId_fkey" FOREIGN KEY ("sourcePaymentId", "customerId") REFERENCES "CustomerPayment" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerAdvanceApplication_targetSaleId_customerId_fkey" FOREIGN KEY ("targetSaleId", "customerId") REFERENCES "Sale" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerAdvanceApplication_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerAdvanceApplication_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "CustomerAdvanceApplication_amount_check" CHECK ("appliedPaisa" > 0)
);

-- CreateTable
CREATE TABLE "CustomerAdvanceApplicationReversal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalApplicationId" TEXT NOT NULL,
    "sourcePaymentId" TEXT NOT NULL,
    "targetSaleId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "reversedPaisa" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "reversedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerAdvanceApplicationReversal_originalApplicationId_sourcePaymentId_targetSaleId_customerId_fkey" FOREIGN KEY ("originalApplicationId", "sourcePaymentId", "targetSaleId", "customerId") REFERENCES "CustomerAdvanceApplication" ("id", "sourcePaymentId", "targetSaleId", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerAdvanceApplicationReversal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerAdvanceApplicationReversal_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "CustomerAdvanceApplicationReversal_amount_check" CHECK ("reversedPaisa" > 0 AND length(trim("reason")) > 0)
);

-- CreateTable
CREATE TABLE "CustomerAdvanceRefund" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "refundNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "customerId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourcePaymentId" TEXT,
    "sourceReturnId" TEXT,
    "amountPaisa" BIGINT NOT NULL,
    "method" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "refundedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerAdvanceRefund_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerAdvanceRefund_sourcePaymentId_customerId_fkey" FOREIGN KEY ("sourcePaymentId", "customerId") REFERENCES "CustomerPayment" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerAdvanceRefund_sourceReturnId_customerId_fkey" FOREIGN KEY ("sourceReturnId", "customerId") REFERENCES "SalesReturn" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerAdvanceRefund_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "CustomerAdvanceRefund_source_check" CHECK (
        ("sourceType" = 'PAYMENT' AND "sourcePaymentId" IS NOT NULL AND "sourceReturnId" IS NULL)
        OR ("sourceType" = 'RETURN_CREDIT' AND "sourceReturnId" IS NOT NULL AND "sourcePaymentId" IS NULL)
    ),
    CONSTRAINT "CustomerAdvanceRefund_amounts_check" CHECK (
        "amountPaisa" > 0
        AND "method" IN ('CASH')
        AND length(trim("reason")) > 0
    )
);

-- CreateTable
CREATE TABLE "CustomerLedgerEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customerId" TEXT NOT NULL,
    "entryType" TEXT NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "debitPaisa" BIGINT NOT NULL DEFAULT 0,
    "creditPaisa" BIGINT NOT NULL DEFAULT 0,
    "runningBalancePaisa" BIGINT NOT NULL,
    "description" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerLedgerEntry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CustomerLedgerEntry_type_check" CHECK (
        "entryType" IN (
            'OPENING_BALANCE',
            'CREDIT_SALE',
            'POS_PAYMENT',
            'CUSTOMER_PAYMENT',
            'PAYMENT_REVERSAL',
            'RETURN_CREDIT',
            'ADVANCE_REFUND'
        )
    ),
    CONSTRAINT "CustomerLedgerEntry_amounts_check" CHECK (
        ("debitPaisa" > 0 AND "creditPaisa" = 0)
        OR ("creditPaisa" > 0 AND "debitPaisa" = 0)
    ),
    CONSTRAINT "CustomerLedgerEntry_description_check" CHECK (length(trim("description")) > 0)
);

-- RedefineTables (preserving all existing data, constraints, indexes, and re-creating triggers)
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
DROP TRIGGER IF EXISTS "SalesReturnSettlement_reconcile_header";

CREATE TABLE "new_Sale" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "customerId" TEXT,
    "status" TEXT NOT NULL,
    "subtotalPaisa" BIGINT NOT NULL,
    "itemDiscountTotalPaisa" BIGINT NOT NULL,
    "invoiceDiscountPaisa" BIGINT NOT NULL DEFAULT 0,
    "grandTotalPaisa" BIGINT NOT NULL,
    "creditAmountPaisa" BIGINT NOT NULL DEFAULT 0,
    "knownCogsPaisa" BIGINT NOT NULL,
    "unknownCostUnits" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "soldAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Sale_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Sale_status_check" CHECK ("status" IN ('COMPLETED')),
    CONSTRAINT "Sale_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "Sale_amounts_check" CHECK (
        "subtotalPaisa" >= 0
        AND "itemDiscountTotalPaisa" >= 0
        AND "invoiceDiscountPaisa" >= 0
        AND "invoiceDiscountPaisa" <= "subtotalPaisa"
        AND "grandTotalPaisa" = "subtotalPaisa" - "invoiceDiscountPaisa"
        AND "creditAmountPaisa" >= 0
        AND "creditAmountPaisa" <= "grandTotalPaisa"
        AND ("creditAmountPaisa" = 0 OR "customerId" IS NOT NULL)
        AND "knownCogsPaisa" >= 0
        AND "unknownCostUnits" >= 0
    )
);
INSERT INTO "new_Sale" ("actorId", "actorName", "clientRequestId", "createdAt", "grandTotalPaisa", "id", "invoiceDiscountPaisa", "invoiceNo", "itemDiscountTotalPaisa", "knownCogsPaisa", "notes", "requestHash", "soldAt", "status", "subtotalPaisa", "unknownCostUnits")
SELECT "actorId", "actorName", "clientRequestId", "createdAt", "grandTotalPaisa", "id", "invoiceDiscountPaisa", "invoiceNo", "itemDiscountTotalPaisa", "knownCogsPaisa", "notes", "requestHash", "soldAt", "status", "subtotalPaisa", "unknownCostUnits" FROM "Sale";
DROP TABLE "Sale";
ALTER TABLE "new_Sale" RENAME TO "Sale";
CREATE UNIQUE INDEX "Sale_invoiceNo_key" ON "Sale"("invoiceNo");
CREATE UNIQUE INDEX "Sale_clientRequestId_key" ON "Sale"("clientRequestId");
CREATE INDEX "Sale_customerId_soldAt_id_idx" ON "Sale"("customerId", "soldAt", "id");
CREATE INDEX "Sale_soldAt_id_idx" ON "Sale"("soldAt", "id");
CREATE INDEX "Sale_createdAt_id_idx" ON "Sale"("createdAt", "id");
CREATE UNIQUE INDEX "Sale_id_customerId_key" ON "Sale"("id", "customerId");

CREATE TABLE "new_SalesReturn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "returnNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "originalSaleId" TEXT NOT NULL,
    "customerId" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalReturnValuePaisa" BIGINT NOT NULL,
    "totalReplacementValuePaisa" BIGINT NOT NULL DEFAULT 0,
    "netDifferencePaisa" BIGINT NOT NULL,
    "settlementType" TEXT NOT NULL,
    "cashRefundPaisa" BIGINT NOT NULL DEFAULT 0,
    "customerCreditPaisa" BIGINT NOT NULL DEFAULT 0,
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
    CONSTRAINT "SalesReturn_originalSaleId_customerId_fkey" FOREIGN KEY ("originalSaleId", "customerId") REFERENCES "Sale" ("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "SalesReturn_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesReturn_type_check" CHECK ("type" IN ('RETURN', 'EXCHANGE')),
    CONSTRAINT "SalesReturn_status_check" CHECK ("status" IN ('COMPLETED')),
    CONSTRAINT "SalesReturn_amounts_check" CHECK (
        "totalReturnValuePaisa" >= 0
        AND "totalReplacementValuePaisa" >= 0
        AND "netDifferencePaisa" = "totalReplacementValuePaisa" - "totalReturnValuePaisa"
        AND "cashRefundPaisa" >= 0
        AND "customerCreditPaisa" >= 0
    ),
    CONSTRAINT "SalesReturn_cost_check" CHECK (
        "knownReturnedCogsPaisa" >= 0
        AND "unknownReturnedCostUnits" >= 0
        AND "knownReplacementCogsPaisa" >= 0
        AND "unknownReplacementCostUnits" >= 0
    ),
    CONSTRAINT "SalesReturn_settlement_check" CHECK (
        ("settlementType" = 'CASH_REFUND' AND "netDifferencePaisa" < 0 AND "cashRefundPaisa" = -"netDifferencePaisa" AND "customerCreditPaisa" = 0 AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("settlementType" = 'CUSTOMER_CREDIT' AND "customerId" IS NOT NULL AND "netDifferencePaisa" < 0 AND "customerCreditPaisa" = -"netDifferencePaisa" AND "cashRefundPaisa" = 0 AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("settlementType" = 'MIXED_CREDIT_AND_CASH_REFUND' AND "customerId" IS NOT NULL AND "netDifferencePaisa" < 0 AND "customerCreditPaisa" > 0 AND "cashRefundPaisa" > 0 AND ("customerCreditPaisa" + "cashRefundPaisa") = -"netDifferencePaisa" AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("settlementType" = 'CASH_ADDITIONAL_PAYMENT' AND "netDifferencePaisa" > 0 AND "cashRefundPaisa" = 0 AND "customerCreditPaisa" = 0 AND "cashReceivedPaisa" >= "netDifferencePaisa" AND "changeReturnedPaisa" = "cashReceivedPaisa" - "netDifferencePaisa")
        OR ("settlementType" = 'EVEN_EXCHANGE' AND "type" = 'EXCHANGE' AND "netDifferencePaisa" = 0 AND "cashRefundPaisa" = 0 AND "customerCreditPaisa" = 0 AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("settlementType" = 'NO_CASH_MOVEMENT' AND "type" = 'RETURN' AND "netDifferencePaisa" = 0 AND "cashRefundPaisa" = 0 AND "customerCreditPaisa" = 0 AND "cashReceivedPaisa" = 0 AND "changeReturnedPaisa" = 0)
    ),
    CONSTRAINT "SalesReturn_idempotency_check" CHECK ("clientRequestId" IS NULL OR "requestHash" IS NOT NULL),
    CONSTRAINT "SalesReturn_reason_check" CHECK (length(trim("reason")) > 0)
);
INSERT INTO "new_SalesReturn" ("actorId", "actorName", "cashReceivedPaisa", "cashRefundPaisa", "changeReturnedPaisa", "clientRequestId", "createdAt", "id", "knownReplacementCogsPaisa", "knownReturnedCogsPaisa", "netDifferencePaisa", "notes", "originalSaleId", "processedAt", "reason", "requestHash", "returnNo", "settlementType", "status", "totalReplacementValuePaisa", "totalReturnValuePaisa", "type", "unknownReplacementCostUnits", "unknownReturnedCostUnits")
SELECT "actorId", "actorName", "cashReceivedPaisa", "cashRefundPaisa", "changeReturnedPaisa", "clientRequestId", "createdAt", "id", "knownReplacementCogsPaisa", "knownReturnedCogsPaisa", "netDifferencePaisa", "notes", "originalSaleId", "processedAt", "reason", "requestHash", "returnNo", "settlementType", "status", "totalReplacementValuePaisa", "totalReturnValuePaisa", "type", "unknownReplacementCostUnits", "unknownReturnedCostUnits" FROM "SalesReturn";
DROP TABLE "SalesReturn";
ALTER TABLE "new_SalesReturn" RENAME TO "SalesReturn";
CREATE UNIQUE INDEX "SalesReturn_returnNo_key" ON "SalesReturn"("returnNo");
CREATE UNIQUE INDEX "SalesReturn_clientRequestId_key" ON "SalesReturn"("clientRequestId");
CREATE INDEX "SalesReturn_originalSaleId_processedAt_id_idx" ON "SalesReturn"("originalSaleId", "processedAt", "id");
CREATE INDEX "SalesReturn_customerId_processedAt_id_idx" ON "SalesReturn"("customerId", "processedAt", "id");
CREATE INDEX "SalesReturn_processedAt_id_idx" ON "SalesReturn"("processedAt", "id");
CREATE UNIQUE INDEX "SalesReturn_id_customerId_key" ON "SalesReturn"("id", "customerId");
CREATE UNIQUE INDEX "SalesReturn_id_originalSaleId_customerId_key" ON "SalesReturn"("id", "originalSaleId", "customerId");

CREATE TABLE "new_SalesReturnSettlement" (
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
        OR ("direction" = 'ACCOUNT_CREDIT' AND "method" = 'CUSTOMER_CREDIT' AND "settlementAmountPaisa" > 0 AND "cashTenderedPaisa" = 0 AND "changeReturnedPaisa" = 0)
        OR ("direction" = 'INBOUND_PAYMENT' AND "method" = 'CASH' AND "settlementAmountPaisa" > 0 AND "cashTenderedPaisa" >= "settlementAmountPaisa" AND "changeReturnedPaisa" = "cashTenderedPaisa" - "settlementAmountPaisa")
        OR ("direction" = 'NONE' AND "method" = 'NONE' AND "settlementAmountPaisa" = 0 AND "cashTenderedPaisa" = 0 AND "changeReturnedPaisa" = 0)
    )
);
INSERT INTO "new_SalesReturnSettlement" ("actorId", "actorName", "cashTenderedPaisa", "changeReturnedPaisa", "direction", "id", "method", "salesReturnId", "settledAt", "settlementAmountPaisa")
SELECT "actorId", "actorName", "cashTenderedPaisa", "changeReturnedPaisa", "direction", "id", "method", "salesReturnId", "settledAt", "settlementAmountPaisa" FROM "SalesReturnSettlement";
DROP TABLE "SalesReturnSettlement";
ALTER TABLE "new_SalesReturnSettlement" RENAME TO "SalesReturnSettlement";
CREATE INDEX "SalesReturnSettlement_salesReturnId_idx" ON "SalesReturnSettlement"("salesReturnId");
CREATE UNIQUE INDEX "SalesReturnSettlement_salesReturnId_direction_method_key" ON "SalesReturnSettlement"("salesReturnId", "direction", "method");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Customer_customerCode_key" ON "Customer"("customerCode");
CREATE INDEX "Customer_isActive_name_id_idx" ON "Customer"("isActive", "name", "id");
CREATE INDEX "Customer_phone_idx" ON "Customer"("phone");

CREATE UNIQUE INDEX "CustomerPayment_receiptNo_key" ON "CustomerPayment"("receiptNo");
CREATE UNIQUE INDEX "CustomerPayment_clientRequestId_key" ON "CustomerPayment"("clientRequestId");
CREATE INDEX "CustomerPayment_customerId_receivedAt_id_idx" ON "CustomerPayment"("customerId", "receivedAt", "id");
CREATE INDEX "CustomerPayment_receivedAt_id_idx" ON "CustomerPayment"("receivedAt", "id");
CREATE UNIQUE INDEX "CustomerPayment_id_customerId_key" ON "CustomerPayment"("id", "customerId");

CREATE INDEX "CustomerPaymentAllocation_customerPaymentId_idx" ON "CustomerPaymentAllocation"("customerPaymentId");
CREATE INDEX "CustomerPaymentAllocation_saleId_idx" ON "CustomerPaymentAllocation"("saleId");
CREATE INDEX "CustomerPaymentAllocation_customerId_idx" ON "CustomerPaymentAllocation"("customerId");
CREATE UNIQUE INDEX "CustomerPaymentAllocation_id_customerPaymentId_saleId_customerId_key" ON "CustomerPaymentAllocation"("id", "customerPaymentId", "saleId", "customerId");

CREATE UNIQUE INDEX "CustomerPaymentReversal_reversalNo_key" ON "CustomerPaymentReversal"("reversalNo");
CREATE UNIQUE INDEX "CustomerPaymentReversal_clientRequestId_key" ON "CustomerPaymentReversal"("clientRequestId");
CREATE INDEX "CustomerPaymentReversal_originalPaymentId_idx" ON "CustomerPaymentReversal"("originalPaymentId");
CREATE INDEX "CustomerPaymentReversal_customerId_reversedAt_id_idx" ON "CustomerPaymentReversal"("customerId", "reversedAt", "id");
CREATE UNIQUE INDEX "CustomerPaymentReversal_id_originalPaymentId_customerId_key" ON "CustomerPaymentReversal"("id", "originalPaymentId", "customerId");

CREATE INDEX "CustomerPaymentAllocationReversal_paymentReversalId_idx" ON "CustomerPaymentAllocationReversal"("paymentReversalId");
CREATE INDEX "CustomerPaymentAllocationReversal_originalAllocationId_idx" ON "CustomerPaymentAllocationReversal"("originalAllocationId");
CREATE INDEX "CustomerPaymentAllocationReversal_saleId_idx" ON "CustomerPaymentAllocationReversal"("saleId");

CREATE INDEX "CustomerReturnCreditAllocation_salesReturnId_idx" ON "CustomerReturnCreditAllocation"("salesReturnId");
CREATE INDEX "CustomerReturnCreditAllocation_targetSaleId_idx" ON "CustomerReturnCreditAllocation"("targetSaleId");
CREATE INDEX "CustomerReturnCreditAllocation_customerId_idx" ON "CustomerReturnCreditAllocation"("customerId");
CREATE UNIQUE INDEX "CustomerReturnCreditAllocation_id_salesReturnId_targetSaleId_customerId_key" ON "CustomerReturnCreditAllocation"("id", "salesReturnId", "targetSaleId", "customerId");

CREATE UNIQUE INDEX "CustomerReturnCreditAllocationReversal_clientRequestId_key" ON "CustomerReturnCreditAllocationReversal"("clientRequestId");
CREATE INDEX "CustomerReturnCreditAllocationReversal_originalAllocationId_idx" ON "CustomerReturnCreditAllocationReversal"("originalAllocationId");
CREATE INDEX "CustomerReturnCreditAllocationReversal_salesReturnId_idx" ON "CustomerReturnCreditAllocationReversal"("salesReturnId");
CREATE INDEX "CustomerReturnCreditAllocationReversal_customerId_reversedAt_id_idx" ON "CustomerReturnCreditAllocationReversal"("customerId", "reversedAt", "id");

CREATE UNIQUE INDEX "CustomerAdvanceApplication_clientRequestId_key" ON "CustomerAdvanceApplication"("clientRequestId");
CREATE INDEX "CustomerAdvanceApplication_sourcePaymentId_idx" ON "CustomerAdvanceApplication"("sourcePaymentId");
CREATE INDEX "CustomerAdvanceApplication_targetSaleId_idx" ON "CustomerAdvanceApplication"("targetSaleId");
CREATE INDEX "CustomerAdvanceApplication_customerId_appliedAt_id_idx" ON "CustomerAdvanceApplication"("customerId", "appliedAt", "id");
CREATE UNIQUE INDEX "CustomerAdvanceApplication_id_sourcePaymentId_targetSaleId_customerId_key" ON "CustomerAdvanceApplication"("id", "sourcePaymentId", "targetSaleId", "customerId");

CREATE UNIQUE INDEX "CustomerAdvanceApplicationReversal_clientRequestId_key" ON "CustomerAdvanceApplicationReversal"("clientRequestId");
CREATE INDEX "CustomerAdvanceApplicationReversal_originalApplicationId_idx" ON "CustomerAdvanceApplicationReversal"("originalApplicationId");
CREATE INDEX "CustomerAdvanceApplicationReversal_customerId_reversedAt_id_idx" ON "CustomerAdvanceApplicationReversal"("customerId", "reversedAt", "id");

CREATE UNIQUE INDEX "CustomerAdvanceRefund_refundNo_key" ON "CustomerAdvanceRefund"("refundNo");
CREATE UNIQUE INDEX "CustomerAdvanceRefund_clientRequestId_key" ON "CustomerAdvanceRefund"("clientRequestId");
CREATE INDEX "CustomerAdvanceRefund_customerId_refundedAt_id_idx" ON "CustomerAdvanceRefund"("customerId", "refundedAt", "id");
CREATE INDEX "CustomerAdvanceRefund_sourcePaymentId_idx" ON "CustomerAdvanceRefund"("sourcePaymentId");
CREATE INDEX "CustomerAdvanceRefund_sourceReturnId_idx" ON "CustomerAdvanceRefund"("sourceReturnId");

CREATE INDEX "CustomerLedgerEntry_customerId_occurredAt_id_idx" ON "CustomerLedgerEntry"("customerId", "occurredAt", "id");
CREATE INDEX "CustomerLedgerEntry_referenceType_referenceId_idx" ON "CustomerLedgerEntry"("referenceType", "referenceId");

-- Seed DocumentSequence rows idempotently
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('CUSTOMER_CODE', 0);
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('CUSTOMER_PAYMENT', 0);
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('PAYMENT_REVERSAL', 0);
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('ADVANCE_REFUND', 0);

-- Re-create historical protection triggers on redefined tables (Sale, SalesReturn, SalesReturnSettlement)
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

CREATE TRIGGER "SalesReturn_enforce_customer_match"
BEFORE INSERT ON "SalesReturn"
WHEN (SELECT s."customerId" FROM "Sale" s WHERE s."id" = NEW."originalSaleId") IS NOT NEW."customerId"
BEGIN
    SELECT RAISE(ABORT, 'SalesReturn.customerId must match original Sale.customerId');
END;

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
              sr."settlementType" = 'CUSTOMER_CREDIT'
              AND NEW."direction" = 'ACCOUNT_CREDIT'
              AND NEW."method" = 'CUSTOMER_CREDIT'
              AND NEW."settlementAmountPaisa" = sr."customerCreditPaisa"
              AND NEW."cashTenderedPaisa" = 0
              AND NEW."changeReturnedPaisa" = 0
          )
          OR (
              sr."settlementType" = 'MIXED_CREDIT_AND_CASH_REFUND'
              AND (
                  (
                      NEW."direction" = 'ACCOUNT_CREDIT'
                      AND NEW."method" = 'CUSTOMER_CREDIT'
                      AND NEW."settlementAmountPaisa" = sr."customerCreditPaisa"
                      AND NEW."cashTenderedPaisa" = 0
                      AND NEW."changeReturnedPaisa" = 0
                  )
                  OR (
                      NEW."direction" = 'OUTBOUND_REFUND'
                      AND NEW."method" = 'CASH'
                      AND NEW."settlementAmountPaisa" = sr."cashRefundPaisa"
                      AND NEW."cashTenderedPaisa" = 0
                      AND NEW."changeReturnedPaisa" = 0
                  )
              )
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

-- Immutability Triggers: Phase 4A Customer Financial Tables
CREATE TRIGGER "CustomerPayment_prevent_update"
BEFORE UPDATE ON "CustomerPayment"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPayment records are immutable');
END;

CREATE TRIGGER "CustomerPayment_prevent_delete"
BEFORE DELETE ON "CustomerPayment"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPayment records cannot be deleted');
END;

CREATE TRIGGER "CustomerPaymentAllocation_prevent_update"
BEFORE UPDATE ON "CustomerPaymentAllocation"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPaymentAllocation records are immutable');
END;

CREATE TRIGGER "CustomerPaymentAllocation_prevent_delete"
BEFORE DELETE ON "CustomerPaymentAllocation"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPaymentAllocation records cannot be deleted');
END;

CREATE TRIGGER "CustomerPaymentReversal_prevent_update"
BEFORE UPDATE ON "CustomerPaymentReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPaymentReversal records are immutable');
END;

CREATE TRIGGER "CustomerPaymentReversal_prevent_delete"
BEFORE DELETE ON "CustomerPaymentReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPaymentReversal records cannot be deleted');
END;

CREATE TRIGGER "CustomerPaymentAllocationReversal_prevent_update"
BEFORE UPDATE ON "CustomerPaymentAllocationReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPaymentAllocationReversal records are immutable');
END;

CREATE TRIGGER "CustomerPaymentAllocationReversal_prevent_delete"
BEFORE DELETE ON "CustomerPaymentAllocationReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerPaymentAllocationReversal records cannot be deleted');
END;

CREATE TRIGGER "CustomerReturnCreditAllocation_prevent_update"
BEFORE UPDATE ON "CustomerReturnCreditAllocation"
BEGIN
    SELECT RAISE(ABORT, 'CustomerReturnCreditAllocation records are immutable');
END;

CREATE TRIGGER "CustomerReturnCreditAllocation_prevent_delete"
BEFORE DELETE ON "CustomerReturnCreditAllocation"
BEGIN
    SELECT RAISE(ABORT, 'CustomerReturnCreditAllocation records cannot be deleted');
END;

CREATE TRIGGER "CustomerReturnCreditAllocationReversal_prevent_update"
BEFORE UPDATE ON "CustomerReturnCreditAllocationReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerReturnCreditAllocationReversal records are immutable');
END;

CREATE TRIGGER "CustomerReturnCreditAllocationReversal_prevent_delete"
BEFORE DELETE ON "CustomerReturnCreditAllocationReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerReturnCreditAllocationReversal records cannot be deleted');
END;

CREATE TRIGGER "CustomerAdvanceApplication_prevent_update"
BEFORE UPDATE ON "CustomerAdvanceApplication"
BEGIN
    SELECT RAISE(ABORT, 'CustomerAdvanceApplication records are immutable');
END;

CREATE TRIGGER "CustomerAdvanceApplication_prevent_delete"
BEFORE DELETE ON "CustomerAdvanceApplication"
BEGIN
    SELECT RAISE(ABORT, 'CustomerAdvanceApplication records cannot be deleted');
END;

CREATE TRIGGER "CustomerAdvanceApplicationReversal_prevent_update"
BEFORE UPDATE ON "CustomerAdvanceApplicationReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerAdvanceApplicationReversal records are immutable');
END;

CREATE TRIGGER "CustomerAdvanceApplicationReversal_prevent_delete"
BEFORE DELETE ON "CustomerAdvanceApplicationReversal"
BEGIN
    SELECT RAISE(ABORT, 'CustomerAdvanceApplicationReversal records cannot be deleted');
END;

CREATE TRIGGER "CustomerAdvanceRefund_prevent_update"
BEFORE UPDATE ON "CustomerAdvanceRefund"
BEGIN
    SELECT RAISE(ABORT, 'CustomerAdvanceRefund records are immutable');
END;

CREATE TRIGGER "CustomerAdvanceRefund_prevent_delete"
BEFORE DELETE ON "CustomerAdvanceRefund"
BEGIN
    SELECT RAISE(ABORT, 'CustomerAdvanceRefund records cannot be deleted');
END;

CREATE TRIGGER "CustomerLedgerEntry_prevent_update"
BEFORE UPDATE ON "CustomerLedgerEntry"
BEGIN
    SELECT RAISE(ABORT, 'CustomerLedgerEntry records are immutable');
END;

CREATE TRIGGER "CustomerLedgerEntry_prevent_delete"
BEFORE DELETE ON "CustomerLedgerEntry"
BEGIN
    SELECT RAISE(ABORT, 'CustomerLedgerEntry records cannot be deleted');
END;
