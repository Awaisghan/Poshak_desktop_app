-- CreateTable
CREATE TABLE "ProductCategory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SizeOption" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ColorOption" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "hexCode" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ProductDesign" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "designCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "brand" TEXT,
    "fabric" TEXT,
    "season" TEXT,
    "description" TEXT,
    "imagePath" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProductDesign_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ProductCategory" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductCategory_name_key" ON "ProductCategory"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCategory_code_key" ON "ProductCategory"("code");

-- CreateIndex
CREATE INDEX "ProductCategory_isActive_sortOrder_id_idx" ON "ProductCategory"("isActive", "sortOrder", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SizeOption_name_key" ON "SizeOption"("name");

-- CreateIndex
CREATE UNIQUE INDEX "SizeOption_code_key" ON "SizeOption"("code");

-- CreateIndex
CREATE INDEX "SizeOption_isActive_sortOrder_id_idx" ON "SizeOption"("isActive", "sortOrder", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ColorOption_name_key" ON "ColorOption"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ColorOption_code_key" ON "ColorOption"("code");

-- CreateIndex
CREATE INDEX "ColorOption_isActive_name_id_idx" ON "ColorOption"("isActive", "name", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductDesign_designCode_key" ON "ProductDesign"("designCode");

-- CreateIndex
CREATE INDEX "ProductDesign_isActive_createdAt_id_idx" ON "ProductDesign"("isActive", "createdAt", "id");

-- CreateIndex
CREATE INDEX "ProductDesign_categoryId_isActive_idx" ON "ProductDesign"("categoryId", "isActive");

-- CreateIndex
CREATE INDEX "ProductDesign_name_idx" ON "ProductDesign"("name");
