const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  listSuppliers,
  getSupplier,
  createSupplier,
  updateSupplier,
} = require('../services/suppliers.service.cjs');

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

const listSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        name: z.string().min(1),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    search: z.string().max(120).optional(),
    includeInactive: z.boolean().optional(),
  })
  .strict()
  .optional();

const getSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(250).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const updateSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(250).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

/**
 * Registers Phase 3A supplier IPC handlers (authenticated by default).
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} ctx
 */
function registerSuppliersIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:suppliers:list', { schema: listSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSuppliers(prisma, input ?? {});
  });

  registerIpc('poshak:suppliers:get', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getSupplier(prisma, input);
  });

  registerIpc('poshak:suppliers:create', { schema: createSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createSupplier(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:update', { schema: updateSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateSupplier(prisma, input, getSessionActor(sessionStore));
  });
}

module.exports = { registerSuppliersIpc };
