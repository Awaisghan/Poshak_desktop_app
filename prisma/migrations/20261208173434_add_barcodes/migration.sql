-- CreateTable
CREATE TABLE "BarcodeSequence" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "nextValue" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "Barcode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "symbology" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "assignedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deactivatedAt" DATETIME,
    "replacedByCode" TEXT,
    "reason" TEXT,
    CONSTRAINT "Barcode_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Barcode_code_check" CHECK (length(trim("code")) >= 1 AND length("code") <= 64),
    CONSTRAINT "Barcode_type_check" CHECK ("type" IN ('INTERNAL_CODE128', 'SUPPLIER_MAPPED')),
    CONSTRAINT "Barcode_symbology_check" CHECK ("symbology" IN ('CODE128', 'EAN13', 'UPCA', 'EAN8', 'CODE39')),
    CONSTRAINT "Barcode_active_deactivated_check" CHECK (("isActive" = 1 AND "deactivatedAt" IS NULL) OR ("isActive" = 0 AND "deactivatedAt" IS NOT NULL)),
    CONSTRAINT "Barcode_inactive_primary_check" CHECK (NOT ("isActive" = 0 AND "isPrimary" = 1))
);

-- CreateIndex
CREATE UNIQUE INDEX "Barcode_code_key" ON "Barcode"("code");

-- CreateIndex
CREATE INDEX "Barcode_variantId_isActive_assignedAt_idx" ON "Barcode"("variantId", "isActive", "assignedAt");

-- CreatePartialUniqueIndex: at most one active primary barcode per variant
CREATE UNIQUE INDEX "Barcode_one_active_primary_per_variant_idx"
ON "Barcode"("variantId")
WHERE "isPrimary" = 1 AND "isActive" = 1;

-- Seed initial BarcodeSequence row (nextValue = 0 so first UPDATE + 1 RETURNING returns 1 -> PSK000000001)
INSERT OR IGNORE INTO "BarcodeSequence" ("id", "nextValue") VALUES (1, 0);
