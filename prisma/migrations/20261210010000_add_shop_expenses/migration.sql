-- Phase 6: Shop Expenses
-- Strictly additive migration preserving all existing data, tables, constraints, and triggers.

CREATE TABLE "ExpenseCategory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ExpenseCategory_name_check" CHECK (length(trim("name")) > 0)
);

CREATE TABLE "Expense" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "expenseNo" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "requestHash" TEXT,
    "categoryId" TEXT NOT NULL,
    "amountPaisa" BIGINT NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expenseDate" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidTo" TEXT,
    "referenceNo" TEXT,
    "description" TEXT NOT NULL,
    "voidReason" TEXT,
    "voidedAt" DATETIME,
    "voidedByActorId" TEXT,
    "voidedByActorName" TEXT,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Expense_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ExpenseCategory" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Expense_amount_check" CHECK ("amountPaisa" > 0),
    CONSTRAINT "Expense_method_check" CHECK ("paymentMethod" IN ('CASH', 'BANK_TRANSFER', 'CHEQUE')),
    CONSTRAINT "Expense_status_check" CHECK ("status" IN ('ACTIVE', 'VOIDED')),
    CONSTRAINT "Expense_description_check" CHECK (length(trim("description")) > 0),
    CONSTRAINT "Expense_void_fields_check" CHECK (
        ("status" = 'ACTIVE'
          AND "voidReason" IS NULL
          AND "voidedAt" IS NULL
          AND "voidedByActorId" IS NULL
          AND "voidedByActorName" IS NULL)
        OR
        ("status" = 'VOIDED'
          AND "voidReason" IS NOT NULL
          AND length(trim("voidReason")) > 0
          AND "voidedAt" IS NOT NULL
          AND "voidedByActorId" IS NOT NULL
          AND "voidedByActorName" IS NOT NULL)
    )
);

-- Indexes
CREATE INDEX "ExpenseCategory_isActive_name_id_idx" ON "ExpenseCategory"("isActive", "name", "id");
CREATE UNIQUE INDEX "ExpenseCategory_name_lower_unique" ON "ExpenseCategory"(lower(trim("name")));

CREATE UNIQUE INDEX "Expense_expenseNo_key" ON "Expense"("expenseNo");
CREATE UNIQUE INDEX "Expense_clientRequestId_key" ON "Expense"("clientRequestId");
CREATE INDEX "Expense_expenseDate_id_idx" ON "Expense"("expenseDate", "id");
CREATE INDEX "Expense_categoryId_expenseDate_id_idx" ON "Expense"("categoryId", "expenseDate", "id");
CREATE INDEX "Expense_status_expenseDate_id_idx" ON "Expense"("status", "expenseDate", "id");

-- Seed DocumentSequence for Expense
INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('EXPENSE', 0);

-- Seed default Pakistani shop expense categories
INSERT OR IGNORE INTO "ExpenseCategory" ("id", "name", "isActive", "updatedAt") VALUES
    ('expcat_rent', 'Shop Rent', true, CURRENT_TIMESTAMP),
    ('expcat_utilities', 'Electricity & Utilities', true, CURRENT_TIMESTAMP),
    ('expcat_salaries', 'Staff Salaries', true, CURRENT_TIMESTAMP),
    ('expcat_packaging', 'Packaging & Bags', true, CURRENT_TIMESTAMP),
    ('expcat_refreshments', 'Tea & Refreshments', true, CURRENT_TIMESTAMP),
    ('expcat_maintenance', 'Shop Maintenance', true, CURRENT_TIMESTAMP),
    ('expcat_marketing', 'Marketing & Ads', true, CURRENT_TIMESTAMP),
    ('expcat_transport', 'Transport & Delivery', true, CURRENT_TIMESTAMP),
    ('expcat_misc', 'Miscellaneous', true, CURRENT_TIMESTAMP);

-- Triggers: Expense immutability & single ACTIVE -> VOIDED transition
CREATE TRIGGER "Expense_prevent_delete"
BEFORE DELETE ON "Expense"
BEGIN
    SELECT RAISE(ABORT, 'Expense records cannot be deleted');
END;

CREATE TRIGGER "Expense_restrict_update"
BEFORE UPDATE ON "Expense"
FOR EACH ROW
WHEN OLD."status" = 'VOIDED'
  OR NEW."status" != 'VOIDED'
  OR NEW."expenseNo" != OLD."expenseNo"
  OR NEW."categoryId" != OLD."categoryId"
  OR NEW."amountPaisa" != OLD."amountPaisa"
  OR NEW."paymentMethod" != OLD."paymentMethod"
  OR NEW."expenseDate" != OLD."expenseDate"
  OR NEW."description" != OLD."description"
  OR NEW."actorId" != OLD."actorId"
  OR NEW."actorName" != OLD."actorName"
BEGIN
    SELECT RAISE(ABORT, 'Expense records can only transition once from ACTIVE to VOIDED');
END;
