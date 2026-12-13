const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  openCashSession,
  recordManualCashMovement,
  closeCashSession,
  getCurrentCashSession,
  listCashSessions,
  getCashSession,
} = require('../services/cash.service.cjs');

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

const openSchema = z
  .object({
    openingFloatPkr: z.string().trim().min(1).max(40),
    businessDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    openingNotes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const movementSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    direction: z.enum(['IN', 'OUT']),
    amountPkr: z.string().trim().min(1).max(40),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

const closeSchema = z
  .object({
    actualCountedPkr: z.string().trim().min(1).max(40),
    closingNotes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const listSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        openedAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  .strict()
  .optional();

const getSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

function registerCashIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:cash:current', {}, async () => {
    const { prisma } = getDatabase();
    return getCurrentCashSession(prisma);
  });

  registerIpc('poshak:cash:open', { schema: openSchema }, async (input) => {
    const { prisma } = getDatabase();
    return openCashSession(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:cash:movement', { schema: movementSchema }, async (input) => {
    const { prisma } = getDatabase();
    return recordManualCashMovement(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:cash:close', { schema: closeSchema }, async (input) => {
    const { prisma } = getDatabase();
    return closeCashSession(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:cash:list', { schema: listSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listCashSessions(prisma, input ?? {});
  });

  registerIpc('poshak:cash:get', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getCashSession(prisma, input);
  });
}

module.exports = { registerCashIpc };
