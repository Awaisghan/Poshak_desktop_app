const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const {
  listDesigns,
  createDesign,
  updateDesign,
  getDesignImageDataUrl,
} = require('../services/designs.service.cjs');

const listDesignsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        createdAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    search: z.string().max(120).optional(),
    categoryId: z.string().min(1).optional(),
    includeInactive: z.boolean().optional(),
  })
  .optional();

const createDesignSchema = z.object({
  designCode: z.string().min(1),
  name: z.string().min(1),
  categoryId: z.string().min(1),
  brand: z.string().nullable().optional(),
  fabric: z.string().nullable().optional(),
  season: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  imageBase64: z.string().nullable().optional(),
});

const updateDesignSchema = z.object({
  id: z.string().min(1),
  designCode: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  categoryId: z.string().min(1).optional(),
  brand: z.string().nullable().optional(),
  fabric: z.string().nullable().optional(),
  season: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  imageBase64: z.string().nullable().optional(),
  removeImage: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

const getImageSchema = z.object({
  filename: z.string().min(1).max(100),
});

/**
 * Registers Product Designs & Image IPC handlers (authenticated by default).
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   appPaths: ReturnType<import('../utils/paths.cjs').resolveAppPaths>,
 * }} ctx
 */
function registerDesignsIpc(ctx) {
  const { registerIpc, appPaths } = ctx;

  registerIpc('poshak:designs:list', { schema: listDesignsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listDesigns(prisma, input ?? {});
  });

  registerIpc('poshak:designs:create', { schema: createDesignSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createDesign(prisma, appPaths.imagesDir, input);
  });

  registerIpc('poshak:designs:update', { schema: updateDesignSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateDesign(prisma, appPaths.imagesDir, input);
  });

  registerIpc('poshak:designs:get-image', { schema: getImageSchema }, async (input) => {
    return getDesignImageDataUrl(appPaths.imagesDir, input.filename);
  });
}

module.exports = { registerDesignsIpc };
