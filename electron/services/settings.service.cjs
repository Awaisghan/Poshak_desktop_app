const { SETTINGS_REGISTRY, validateSettingEntry } = require('./settings.registry.cjs');
const { recordAudit } = require('./audit.service.cjs');

/**
 * Lists all known settings merged with their persisted database values.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 */
async function listSettings(prisma) {
  const rows = await prisma.appSetting.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));

  return SETTINGS_REGISTRY.map((def) => {
    const persisted = byKey.get(def.key);
    return {
      key: def.key,
      label: def.label,
      category: def.category,
      valueType: def.valueType,
      description: def.description,
      value: persisted ? persisted.value : def.defaultValue,
      updatedAt: persisted ? persisted.updatedAt.toISOString() : null,
    };
  });
}

/**
 * Validates and updates one or more settings inside a single atomic transaction,
 * recording an AuditLog entry for every changed key.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {Array<{ key: string, value: string }>} updates
 */
async function updateSettings(prisma, updates) {
  const validated = updates.map((item) => validateSettingEntry(item.key, item.value));

  return prisma.$transaction(async (tx) => {
    const updatedKeys = [];

    for (const { def, value } of validated) {
      const existing = await tx.appSetting.findUnique({ where: { key: def.key } });
      const previousValue = existing ? existing.value : def.defaultValue;

      if (existing && previousValue === value) {
        continue;
      }

      await tx.appSetting.upsert({
        where: { key: def.key },
        update: {
          value,
          valueType: def.valueType,
          category: def.category,
          description: def.description,
        },
        create: {
          key: def.key,
          value,
          valueType: def.valueType,
          category: def.category,
          description: def.description,
        },
      });

      await recordAudit(tx, {
        action: 'SETTING_UPDATED',
        entityType: 'AppSetting',
        entityId: def.key,
        before: { key: def.key, value: def.isSensitive ? '[REDACTED]' : previousValue },
        after: { key: def.key, value: def.isSensitive ? '[REDACTED]' : value },
      });

      updatedKeys.push(def.key);
    }

    return { updatedKeys };
  });
}

module.exports = {
  listSettings,
  updateSettings,
};
