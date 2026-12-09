const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { listSettings, updateSettings } = require('../services/settings.service.cjs');

const updateSettingsSchema = z.object({
  updates: z
    .array(
      z.object({
        key: z.string().min(1),
        value: z.string(),
      }),
    )
    .min(1, 'At least one setting update is required'),
});

/**
 * Registers Application Settings IPC handlers.
 *
 * @param {{ registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'] }} ctx
 */
function registerSettingsIpc(ctx) {
  const { registerIpc } = ctx;

  registerIpc('poshak:settings:list', {}, async () => {
    const { prisma } = getDatabase();
    return listSettings(prisma);
  });

  registerIpc('poshak:settings:update', { schema: updateSettingsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateSettings(prisma, input.updates);
  });
}

module.exports = { registerSettingsIpc };
