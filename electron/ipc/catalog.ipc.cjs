const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const {
  listCategories,
  createCategory,
  updateCategory,
  listSizes,
  createSize,
  updateSize,
  listColors,
  createColor,
  updateColor,
} = require('../services/catalog.service.cjs');

const listQuerySchema = z.object({ includeInactive: z.boolean().optional() }).optional();

const createAttrSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  sortOrder: z.number().int().optional(),
});

const updateAttrSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  code: z.string().min(1).optional(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
});

const createColorSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  hexCode: z.string().nullable().optional(),
});

const updateColorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  code: z.string().min(1).optional(),
  hexCode: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

/**
 * Registers Categories, Sizes, and Colors IPC handlers (authenticated by default).
 *
 * @param {{ registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'] }} ctx
 */
function registerCatalogIpc(ctx) {
  const { registerIpc } = ctx;

  registerIpc('poshak:catalog:categories:list', { schema: listQuerySchema }, async (input) => {
    const { prisma } = getDatabase();
    return listCategories(prisma, input ?? {});
  });

  registerIpc('poshak:catalog:categories:create', { schema: createAttrSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createCategory(prisma, input);
  });

  registerIpc('poshak:catalog:categories:update', { schema: updateAttrSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateCategory(prisma, input);
  });

  registerIpc('poshak:catalog:sizes:list', { schema: listQuerySchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSizes(prisma, input ?? {});
  });

  registerIpc('poshak:catalog:sizes:create', { schema: createAttrSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createSize(prisma, input);
  });

  registerIpc('poshak:catalog:sizes:update', { schema: updateAttrSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateSize(prisma, input);
  });

  registerIpc('poshak:catalog:colors:list', { schema: listQuerySchema }, async (input) => {
    const { prisma } = getDatabase();
    return listColors(prisma, input ?? {});
  });

  registerIpc('poshak:catalog:colors:create', { schema: createColorSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createColor(prisma, input);
  });

  registerIpc('poshak:catalog:colors:update', { schema: updateColorSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateColor(prisma, input);
  });
}

module.exports = { registerCatalogIpc };
