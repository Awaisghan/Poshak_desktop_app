-- Phase 5: Cash Management & Daily Cash Drawer
-- Strictly additive migration preserving all existing data, tables, constraints, and triggers.

CREATE TABLE "CashSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionNo" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "openingFloatPaisa" BIGINT NOT NULL,
    "expectedClosingPaisa" BIGINT,
    "actualCountedPaisa" BIGINT,
    "variancePaisa" BIGINT,
    "openingNotes" TEXT,
    "closingNotes" TEXT,
    "openedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" DATETIME,
    "openedByActorId" TEXT NOT NULL,
    "openedByActorName" TEXT NOT NULL,
    "closedByActorId" TEXT,
    "closedByActorName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CashSession_status_check" CHECK ("status" IN ('OPEN', 'CLOSED')),
    CONSTRAINT "CashSession_opening_check" CHECK ("openingFloatPaisa" >= 0),
    CONSTRAINT "CashSession_close_fields_check" CHECK (
        ("status" = 'OPEN'
          AND "expectedClosingPaisa" IS NULL
          AND "actualCountedPaisa" IS NULL
          AND "variancePaisa" IS NULL
          AND "closedAt" IS NULL
          AND "closedByActorId" IS NULL
          AND "closedByActorName" IS NULL)
        OR
        ("status" = 'CLOSED'
          AND "expectedClosingPaisa" IS NOT NULL
          AND "actualCountedPaisa" IS NOT NULL
          AND "actualCountedPaisa" >= 0
          AND "variancePaisa" = "actualCountedPaisa" - "expectedClosingPaisa"
          AND "closedAt" IS NOT NULL
          AND "closedByActorId" IS NOT NULL
          AND "closedByActorName" IS NOT NULL)
    )
);

CREATE TABLE "CashMovement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cashSessionId" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "direction" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountPaisa" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CashMovement_cashSessionId_fkey" FOREIGN KEY ("cashSessionId") REFERENCES "CashSession" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashMovement_direction_check" CHECK ("direction" IN ('IN', 'OUT')),
    CONSTRAINT "CashMovement_category_check" CHECK ("category" IN (
        'MANUAL_CASH_IN',
        'MANUAL_CASH_OUT',
        'POS_SALE_CASH',
        'SALES_RETURN_CASH_REFUND',
        'SALES_EXCHANGE_CASH_IN',
        'CUSTOMER_PAYMENT_CASH',
        'CUSTOMER_ADVANCE_REFUND_CASH',
        'SUPPLIER_PAYMENT_CASH',
        'PURCHASE_RETURN_CASH_REFUND',
        'SUPPLIER_ADVANCE_REFUND_CASH'
    )),
    CONSTRAINT "CashMovement_amount_check" CHECK ("amountPaisa" > 0),
    CONSTRAINT "CashMovement_reason_check" CHECK (length(trim("reason")) > 0)
);

-- Indexes
CREATE UNIQUE INDEX "CashSession_sessionNo_key" ON "CashSession"("sessionNo");
CREATE INDEX "CashSession_status_openedAt_id_idx" ON "CashSession"("status", "openedAt", "id");
CREATE INDEX "CashSession_businessDate_openedAt_id_idx" ON "CashSession"("businessDate", "openedAt", "id");
-- Enforce at most ONE OPEN cash drawer session at the database level
CREATE UNIQUE INDEX "CashSession_single_open_unique" ON "CashSession"("status") WHERE "status" = 'OPEN';

CREATE UNIQUE INDEX "CashMovement_clientRequestId_key" ON "CashMovement"("clientRequestId");
CREATE INDEX "CashMovement_cashSessionId_occurredAt_id_idx" ON "CashMovement"("cashSessionId", "occurredAt", "id");
CREATE INDEX "CashMovement_category_occurredAt_id_idx" ON "CashMovement"("category", "occurredAt", "id");
CREATE INDEX "CashMovement_referenceType_referenceId_idx" ON "CashMovement"("referenceType", "referenceId");

-- Seed DocumentSequence for CashSession
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('CASH_SESSION', 0);

-- Triggers: CashSession immutability & single OPEN -> CLOSED transition
CREATE TRIGGER "CashSession_prevent_delete"
BEFORE DELETE ON "CashSession"
BEGIN
    SELECT RAISE(ABORT, 'CashSession records cannot be deleted');
END;

CREATE TRIGGER "CashSession_restrict_update"
BEFORE UPDATE ON "CashSession"
FOR EACH ROW
WHEN OLD."status" = 'CLOSED'
  OR NEW."status" != 'CLOSED'
  OR NEW."sessionNo" != OLD."sessionNo"
  OR NEW."businessDate" != OLD."businessDate"
  OR NEW."openingFloatPaisa" != OLD."openingFloatPaisa"
  OR NEW."openedAt" != OLD."openedAt"
  OR NEW."openedByActorId" != OLD."openedByActorId"
  OR NEW."openedByActorName" != OLD."openedByActorName"
BEGIN
    SELECT RAISE(ABORT, 'CashSession can only transition once from OPEN to CLOSED');
END;

-- Triggers: CashMovement immutability & block writes to CLOSED sessions
CREATE TRIGGER "CashMovement_require_open_session"
BEFORE INSERT ON "CashMovement"
FOR EACH ROW
WHEN NOT EXISTS (
    SELECT 1 FROM "CashSession" cs
    WHERE cs."id" = NEW."cashSessionId"
      AND cs."status" = 'OPEN'
)
BEGIN
    SELECT RAISE(ABORT, 'CashMovement can only be inserted into an OPEN CashSession');
END;

CREATE TRIGGER "CashMovement_prevent_update"
BEFORE UPDATE ON "CashMovement"
BEGIN
    SELECT RAISE(ABORT, 'CashMovement records are immutable');
END;

CREATE TRIGGER "CashMovement_prevent_delete"
BEFORE DELETE ON "CashMovement"
BEGIN
    SELECT RAISE(ABORT, 'CashMovement records are immutable');
END;
