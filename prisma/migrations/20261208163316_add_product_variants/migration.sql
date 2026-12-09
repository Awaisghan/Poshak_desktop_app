-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "designId" TEXT NOT NULL,
    "sizeId" TEXT NOT NULL,
    "colorId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "sellingPricePaisa" BIGINT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProductVariant_designId_fkey" FOREIGN KEY ("designId") REFERENCES "ProductDesign" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProductVariant_sizeId_fkey" FOREIGN KEY ("sizeId") REFERENCES "SizeOption" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProductVariant_colorId_fkey" FOREIGN KEY ("colorId") REFERENCES "ColorOption" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProductVariant_sellingPricePaisa_check" CHECK ("sellingPricePaisa" >= 0),
    CONSTRAINT "ProductVariant_sku_check" CHECK (length(trim("sku")) > 0 AND length("sku") <= 48)
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE INDEX "ProductVariant_designId_isActive_idx" ON "ProductVariant"("designId", "isActive");

-- CreateIndex
CREATE INDEX "ProductVariant_sizeId_isActive_idx" ON "ProductVariant"("sizeId", "isActive");

-- CreateIndex
CREATE INDEX "ProductVariant_colorId_isActive_idx" ON "ProductVariant"("colorId", "isActive");

-- CreateIndex
CREATE INDEX "ProductVariant_isActive_createdAt_id_idx" ON "ProductVariant"("isActive", "createdAt", "id");

-- CreateIndex
CREATE INDEX "ProductVariant_createdAt_id_idx" ON "ProductVariant"("createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_designId_sizeId_colorId_key" ON "ProductVariant"("designId", "sizeId", "colorId");


-- ImmutabilityTrigger: prevent modifying ProductVariant.sku after creation
CREATE TRIGGER "ProductVariant_immutable_sku"
BEFORE UPDATE OF "sku" ON "ProductVariant"
WHEN NEW."sku" != OLD."sku"
BEGIN
    SELECT RAISE(ABORT, 'ProductVariant SKU is immutable and cannot be modified');
END;
