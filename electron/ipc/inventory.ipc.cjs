const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  MOVEMENT_TYPES,
  listInventory,
  listVariantBatches,
  listStockMovements,
  receiveStock,
  adjustStock,
  updateVariantThreshold,
  verifyStockIntegrity,
} = require('../services/inventory.service.cjs');
const {
  getOpeningStockStatus,
  previewOpeningStockImport,
  commitOpeningStockImport,
} = require('../services/opening-stock.service.cjs');

function getSessionActor(sessionStore) {
  const session = sessionStore?.getSession?.();
  if (!session || !session.accountId || !session.email) {
    throw new AppError('UNAUTHORIZED', 'Authenticated session actor is required.');
  }
  return {
    actorId: session.accountId,
    actorName: session.email,
  };
}

const listInventorySchema = z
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
    stockFilter: z.enum(['all', 'in_stock', 'low_stock', 'out_of_stock']).optional(),
    includeInactive: z.boolean().optional(),
  })
  .strict()
  .optional();

const listBatchesSchema = z
  .object({
    variantId: z.string().trim().min(1),
  })
  .strict();

const listMovementsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        createdAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    variantId: z.string().trim().min(1).optional(),
    movementType: z.enum(MOVEMENT_TYPES).optional(),
  })
  .strict()
  .optional();

const receiveStockSchema = z
  .object({
    variantId: z.string().trim().min(1),
    quantity: z.number().int().positive().max(100000),
    costUnknown: z.boolean().optional(),
    costPerUnitPkr: z.string().max(40).nullable().optional(),
    sourceRef: z.string().trim().max(120).optional(),
    notes: z.string().trim().max(300).optional(),
  })
  .strict();

const adjustStockSchema = z
  .object({
    variantId: z.string().trim().min(1),
    direction: z.enum(['IN', 'OUT']),
    quantity: z.number().int().positive().max(100000),
    costUnknown: z.boolean().optional(),
    costPerUnitPkr: z.string().max(40).nullable().optional(),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

const updateThresholdSchema = z
  .object({
    variantId: z.string().trim().min(1),
    lowStockThreshold: z.number().int().min(0).max(10000).nullable(),
  })
  .strict();

const verifyIntegritySchema = z
  .object({
    variantId: z.string().trim().min(1).optional(),
  })
  .strict()
  .optional();

const openingPreviewSchema = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    fileBase64: z.string().min(1),
  })
  .strict();

const openingCommitSchema = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    fileBase64: z.string().min(1),
    confirmExceptionalSecondImport: z.boolean().optional(),
    confirmDuplicateVariantSupplement: z.boolean().optional(),
    reason: z.string().trim().max(250).optional(),
  })
  .strict();

/**
 * Registers Phase 2D inventory & opening-stock IPC handlers (authenticated by default).
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} ctx
 */
function registerInventoryIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:inventory:list', { schema: listInventorySchema }, async (input) => {
    const { prisma } = getDatabase();
    return listInventory(prisma, input ?? {});
  });

  registerIpc('poshak:inventory:batches:list', { schema: listBatchesSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listVariantBatches(prisma, input);
  });

  registerIpc('poshak:inventory:movements:list', { schema: listMovementsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listStockMovements(prisma, input ?? {});
  });

  registerIpc('poshak:inventory:receive', { schema: receiveStockSchema }, async (input) => {
    const { prisma } = getDatabase();
    return receiveStock(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:inventory:adjust', { schema: adjustStockSchema }, async (input) => {
    const { prisma } = getDatabase();
    return adjustStock(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:inventory:threshold:update', { schema: updateThresholdSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateVariantThreshold(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:inventory:verify-integrity', { schema: verifyIntegritySchema }, async (input) => {
    const { prisma } = getDatabase();
    return verifyStockIntegrity(prisma, input ?? {});
  });

  registerIpc('poshak:inventory:opening-stock:status', {}, async () => {
    const { prisma } = getDatabase();
    return getOpeningStockStatus(prisma);
  });

  registerIpc('poshak:inventory:opening-stock:preview', { schema: openingPreviewSchema }, async (input) => {
    const { prisma } = getDatabase();
    return previewOpeningStockImport(prisma, input);
  });

  registerIpc('poshak:inventory:opening-stock:commit', { schema: openingCommitSchema }, async (input) => {
    const { prisma } = getDatabase();
    return commitOpeningStockImport(prisma, input, getSessionActor(sessionStore));
  });
}

module.exports = { registerInventoryIpc };
