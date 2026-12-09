const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { listAuditLogs } = require('../services/audit.service.cjs');

const listAuditSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        createdAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    action: z.string().min(1).optional(),
    entityType: z.string().min(1).optional(),
  })
  .optional();

/**
 * Registers read-only Audit Log IPC handlers.
 *
 * @param {{ registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'] }} ctx
 */
function registerAuditIpc(ctx) {
  const { registerIpc } = ctx;

  registerIpc('poshak:audit:list', { schema: listAuditSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listAuditLogs(prisma, input ?? {});
  });
}

module.exports = { registerAuditIpc };
