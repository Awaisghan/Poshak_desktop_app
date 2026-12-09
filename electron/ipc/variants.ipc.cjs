const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const {
  listVariants,
  createVariant,
  bulkCreateVariants,
  updateVariant,
} = require('../services/variants.service.cjs');

const listVariantsSchema = z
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
    designId: z.string().min(1).optional(),
    sizeId: z.string().min(1).optional(),
    colorId: z.string().min(1).optional(),
    includeInactive: z.boolean().optional(),
  })
  .optional();

const createVariantSchema = z
  .object({
    designId: z.string().min(1),
    sizeId: z.string().min(1),
    colorId: z.string().min(1),
    sellingPricePkr: z.string().min(1),
  })
  .strict();

const bulkCreateVariantsSchema = z
  .object({
    designId: z.string().min(1),
    sizeIds: z.array(z.string().min(1)).min(1),
    colorIds: z.array(z.string().min(1)).min(1),
    sellingPricePkr: z.string().min(1),
  })
  .strict();

const updateVariantSchema = z
  .object({
    id: z.string().min(1),
    sellingPricePkr: z.string().min(1).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

/**
 * Registers ProductVariant IPC handlers (authenticated by default).
 *
 * @param {{ registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'] }} ctx
 */
function registerVariantsIpc(ctx) {
  const { registerIpc } = ctx;

  registerIpc('poshak:variants:list', { schema: listVariantsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listVariants(prisma, input ?? {});
  });

  registerIpc('poshak:variants:create', { schema: createVariantSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createVariant(prisma, input);
  });

  registerIpc('poshak:variants:bulk-create', { schema: bulkCreateVariantsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return bulkCreateVariants(prisma, input);
  });

  registerIpc('poshak:variants:update', { schema: updateVariantSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateVariant(prisma, input);
  });
}

module.exports = { registerVariantsIpc };
