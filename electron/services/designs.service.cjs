const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { recordAudit } = require('./audit.service.cjs');
const {
  saveProductImage,
  deleteProductImage,
  readProductImageDataUrl,
} = require('./image.service.cjs');

const designCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, 'Design code is required.')
  .max(40, 'Design code must be 40 characters or fewer.')
  .regex(/^[A-Z0-9_-]+$/, 'Design code may only contain letters, numbers, hyphens, and underscores.');

function optionalText(max) {
  return z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));
}

function serializeDesign(row) {
  return {
    id: row.id,
    designCode: row.designCode,
    name: row.name,
    categoryId: row.categoryId,
    categoryName: row.category?.name ?? '',
    categoryCode: row.category?.code ?? '',
    brand: row.brand,
    fabric: row.fabric,
    season: row.season,
    description: row.description,
    imagePath: row.imagePath,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Cursor-paginated product design listing (O(log N) for 50,000+ rows).
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 */
async function listDesigns(prisma, query = {}) {
  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const where = {};

  if (!query.includeInactive) {
    where.isActive = true;
  }
  if (query.categoryId) {
    where.categoryId = query.categoryId;
  }
  if (query.search && query.search.trim().length > 0) {
    const term = query.search.trim();
    where.AND = [
      {
        OR: [
          { designCode: { contains: term.toUpperCase() } },
          { name: { contains: term } },
          { brand: { contains: term } },
          { fabric: { contains: term } },
        ],
      },
    ];
  }

  if (query.cursor) {
    const cursorDate = new Date(query.cursor.createdAt);
    const cursorFilter = {
      OR: [
        { createdAt: { lt: cursorDate } },
        { createdAt: cursorDate, id: { lt: query.cursor.id } },
      ],
    };
    where.AND = where.AND ? [...where.AND, cursorFilter] : [cursorFilter];
  }

  const rows = await prisma.productDesign.findMany({
    where,
    include: { category: { select: { id: true, name: true, code: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    items: items.map(serializeDesign),
    nextCursor:
      hasMore && last
        ? { createdAt: last.createdAt.toISOString(), id: last.id }
        : null,
  };
}

/**
 * Creates a ProductDesign with optional magic-byte-validated image upload and
 * automatic orphan cleanup if the database transaction fails.
 */
async function createDesign(prisma, imagesDir, input) {
  const designCode = designCodeSchema.parse(input.designCode);
  const name = z.string().trim().min(1, 'Design name is required.').max(120).parse(input.name);
  const categoryId = z.string().min(1, 'Category is required.').parse(input.categoryId);
  const brand = optionalText(80).parse(input.brand);
  const fabric = optionalText(80).parse(input.fabric);
  const season = optionalText(60).parse(input.season);
  const description = optionalText(500).parse(input.description);

  const category = await prisma.productCategory.findUnique({ where: { id: categoryId } });
  if (!category || !category.isActive) {
    throw new AppError('INVALID_CATEGORY', 'Selected category is invalid or inactive.');
  }

  let savedImageFilename = null;
  if (input.imageBase64) {
    const saved = saveProductImage(imagesDir, input.imageBase64);
    savedImageFilename = saved.filename;
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      const design = await tx.productDesign.create({
        data: {
          designCode,
          name,
          categoryId,
          brand,
          fabric,
          season,
          description,
          imagePath: savedImageFilename,
        },
        include: { category: { select: { id: true, name: true, code: true } } },
      });

      await recordAudit(tx, {
        action: 'PRODUCT_DESIGN_CREATED',
        entityType: 'ProductDesign',
        entityId: design.id,
        after: {
          designCode: design.designCode,
          name: design.name,
          categoryId: design.categoryId,
          imagePath: design.imagePath,
        },
      });

      return design;
    });

    return serializeDesign(created);
  } catch (err) {
    // Clean up newly written image file so failed DB writes never leave orphans
    if (savedImageFilename) {
      deleteProductImage(imagesDir, savedImageFilename);
    }
    if (err && typeof err === 'object' && err.code === 'P2002') {
      throw new AppError('DUPLICATE_ENTRY', `Design code "${designCode}" already exists.`);
    }
    throw err;
  }
}

/**
 * Updates a ProductDesign with safe image replacement/removal and orphan cleanup.
 */
async function updateDesign(prisma, imagesDir, input) {
  const existing = await prisma.productDesign.findUnique({ where: { id: input.id } });
  if (!existing) {
    throw new AppError('NOT_FOUND', 'Product design not found.');
  }

  const data = {};
  if (input.designCode !== undefined) data.designCode = designCodeSchema.parse(input.designCode);
  if (input.name !== undefined)
    data.name = z.string().trim().min(1).max(120).parse(input.name);
  if (input.categoryId !== undefined) {
    const cat = await prisma.productCategory.findUnique({ where: { id: input.categoryId } });
    if (!cat) throw new AppError('INVALID_CATEGORY', 'Selected category does not exist.');
    data.categoryId = cat.id;
  }
  if (input.brand !== undefined) data.brand = optionalText(80).parse(input.brand);
  if (input.fabric !== undefined) data.fabric = optionalText(80).parse(input.fabric);
  if (input.season !== undefined) data.season = optionalText(60).parse(input.season);
  if (input.description !== undefined)
    data.description = optionalText(500).parse(input.description);
  if (input.isActive !== undefined) data.isActive = Boolean(input.isActive);

  let newImageFilename = null;
  let oldImageToDelete = null;

  if (input.imageBase64) {
    const saved = saveProductImage(imagesDir, input.imageBase64);
    newImageFilename = saved.filename;
    data.imagePath = newImageFilename;
    if (existing.imagePath) {
      oldImageToDelete = existing.imagePath;
    }
  } else if (input.removeImage) {
    data.imagePath = null;
    if (existing.imagePath) {
      oldImageToDelete = existing.imagePath;
    }
  }

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.productDesign.update({
        where: { id: existing.id },
        data,
        include: { category: { select: { id: true, name: true, code: true } } },
      });

      await recordAudit(tx, {
        action: 'PRODUCT_DESIGN_UPDATED',
        entityType: 'ProductDesign',
        entityId: row.id,
        before: {
          designCode: existing.designCode,
          name: existing.name,
          categoryId: existing.categoryId,
          imagePath: existing.imagePath,
          isActive: existing.isActive,
        },
        after: {
          designCode: row.designCode,
          name: row.name,
          categoryId: row.categoryId,
          imagePath: row.imagePath,
          isActive: row.isActive,
        },
      });

      return row;
    });

    // Only unlink old image after DB commit succeeds
    if (oldImageToDelete) {
      deleteProductImage(imagesDir, oldImageToDelete);
    }

    return serializeDesign(updated);
  } catch (err) {
    if (newImageFilename) {
      deleteProductImage(imagesDir, newImageFilename);
    }
    if (err && typeof err === 'object' && err.code === 'P2002') {
      throw new AppError('DUPLICATE_ENTRY', 'Design code already exists.');
    }
    throw err;
  }
}

function getDesignImageDataUrl(imagesDir, filename) {
  return readProductImageDataUrl(imagesDir, filename);
}

module.exports = {
  listDesigns,
  createDesign,
  updateDesign,
  getDesignImageDataUrl,
};
