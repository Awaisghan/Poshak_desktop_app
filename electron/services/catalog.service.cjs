const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { recordAudit } = require('./audit.service.cjs');

const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, 'Code is required.')
  .max(20, 'Code must be 20 characters or fewer.')
  .regex(/^[A-Z0-9_-]+$/, 'Code may only contain letters, numbers, hyphens, and underscores.');

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Hex color must be in #RRGGBB format.')
  .nullable()
  .optional();

function mapPrismaUniqueError(error, label) {
  if (error && typeof error === 'object' && error.code === 'P2002') {
    return new AppError('DUPLICATE_ENTRY', `${label} name or code already exists.`);
  }
  return error;
}

// --- Categories ---
async function listCategories(prisma, { includeInactive = false } = {}) {
  return prisma.productCategory.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
}

async function createCategory(prisma, input) {
  const name = z.string().trim().min(1).max(60).parse(input.name);
  const code = codeSchema.parse(input.code);
  const sortOrder = z.number().int().min(0).max(9999).default(0).parse(input.sortOrder ?? 0);

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.productCategory.create({
        data: { name, code, sortOrder },
      });
      await recordAudit(tx, {
        action: 'CATEGORY_CREATED',
        entityType: 'ProductCategory',
        entityId: created.id,
        after: { name: created.name, code: created.code, sortOrder: created.sortOrder },
      });
      return created;
    });
  } catch (err) {
    throw mapPrismaUniqueError(err, 'Category');
  }
}

async function updateCategory(prisma, input) {
  const existing = await prisma.productCategory.findUnique({ where: { id: input.id } });
  if (!existing) throw new AppError('NOT_FOUND', 'Category not found.');

  const data = {};
  if (input.name !== undefined) data.name = z.string().trim().min(1).max(60).parse(input.name);
  if (input.code !== undefined) data.code = codeSchema.parse(input.code);
  if (input.sortOrder !== undefined)
    data.sortOrder = z.number().int().min(0).max(9999).parse(input.sortOrder);
  if (input.isActive !== undefined) data.isActive = Boolean(input.isActive);

  try {
    return await prisma.$transaction(async (tx) => {
      const updated = await tx.productCategory.update({
        where: { id: existing.id },
        data,
      });
      await recordAudit(tx, {
        action: 'CATEGORY_UPDATED',
        entityType: 'ProductCategory',
        entityId: updated.id,
        before: { name: existing.name, code: existing.code, isActive: existing.isActive },
        after: { name: updated.name, code: updated.code, isActive: updated.isActive },
      });
      return updated;
    });
  } catch (err) {
    throw mapPrismaUniqueError(err, 'Category');
  }
}

// --- Sizes ---
async function listSizes(prisma, { includeInactive = false } = {}) {
  return prisma.sizeOption.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
}

async function createSize(prisma, input) {
  const name = z.string().trim().min(1).max(40).parse(input.name);
  const code = codeSchema.parse(input.code);
  const sortOrder = z.number().int().min(0).max(9999).default(0).parse(input.sortOrder ?? 0);

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.sizeOption.create({
        data: { name, code, sortOrder },
      });
      await recordAudit(tx, {
        action: 'SIZE_CREATED',
        entityType: 'SizeOption',
        entityId: created.id,
        after: { name: created.name, code: created.code, sortOrder: created.sortOrder },
      });
      return created;
    });
  } catch (err) {
    throw mapPrismaUniqueError(err, 'Size');
  }
}

async function updateSize(prisma, input) {
  const existing = await prisma.sizeOption.findUnique({ where: { id: input.id } });
  if (!existing) throw new AppError('NOT_FOUND', 'Size not found.');

  const data = {};
  if (input.name !== undefined) data.name = z.string().trim().min(1).max(40).parse(input.name);
  if (input.code !== undefined) data.code = codeSchema.parse(input.code);
  if (input.sortOrder !== undefined)
    data.sortOrder = z.number().int().min(0).max(9999).parse(input.sortOrder);
  if (input.isActive !== undefined) data.isActive = Boolean(input.isActive);

  try {
    return await prisma.$transaction(async (tx) => {
      const updated = await tx.sizeOption.update({
        where: { id: existing.id },
        data,
      });
      await recordAudit(tx, {
        action: 'SIZE_UPDATED',
        entityType: 'SizeOption',
        entityId: updated.id,
        before: { name: existing.name, code: existing.code, isActive: existing.isActive },
        after: { name: updated.name, code: updated.code, isActive: updated.isActive },
      });
      return updated;
    });
  } catch (err) {
    throw mapPrismaUniqueError(err, 'Size');
  }
}

// --- Colors ---
async function listColors(prisma, { includeInactive = false } = {}) {
  return prisma.colorOption.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: [{ name: 'asc' }],
  });
}

async function createColor(prisma, input) {
  const name = z.string().trim().min(1).max(40).parse(input.name);
  const code = codeSchema.parse(input.code);
  const hexCode = hexColorSchema.parse(input.hexCode ?? null);

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.colorOption.create({
        data: { name, code, hexCode: hexCode ?? null },
      });
      await recordAudit(tx, {
        action: 'COLOR_CREATED',
        entityType: 'ColorOption',
        entityId: created.id,
        after: { name: created.name, code: created.code, hexCode: created.hexCode },
      });
      return created;
    });
  } catch (err) {
    throw mapPrismaUniqueError(err, 'Color');
  }
}

async function updateColor(prisma, input) {
  const existing = await prisma.colorOption.findUnique({ where: { id: input.id } });
  if (!existing) throw new AppError('NOT_FOUND', 'Color not found.');

  const data = {};
  if (input.name !== undefined) data.name = z.string().trim().min(1).max(40).parse(input.name);
  if (input.code !== undefined) data.code = codeSchema.parse(input.code);
  if (input.hexCode !== undefined) data.hexCode = hexColorSchema.parse(input.hexCode) ?? null;
  if (input.isActive !== undefined) data.isActive = Boolean(input.isActive);

  try {
    return await prisma.$transaction(async (tx) => {
      const updated = await tx.colorOption.update({
        where: { id: existing.id },
        data,
      });
      await recordAudit(tx, {
        action: 'COLOR_UPDATED',
        entityType: 'ColorOption',
        entityId: updated.id,
        before: { name: existing.name, code: existing.code, isActive: existing.isActive },
        after: { name: updated.name, code: updated.code, isActive: updated.isActive },
      });
      return updated;
    });
  } catch (err) {
    throw mapPrismaUniqueError(err, 'Color');
  }
}

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  listSizes,
  createSize,
  updateSize,
  listColors,
  createColor,
  updateColor,
};
