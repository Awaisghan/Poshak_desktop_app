const { SETTINGS_REGISTRY } = require('../services/settings.registry.cjs');

const DEFAULT_CATEGORIES = [
  { name: '3-Piece Stitched', code: '3PS', sortOrder: 1 },
  { name: '3-Piece Unstitched', code: '3PU', sortOrder: 2 },
  { name: '2-Piece', code: '2PC', sortOrder: 3 },
  { name: 'Kurti', code: 'KRT', sortOrder: 4 },
  { name: 'Bridal / Party', code: 'BRD', sortOrder: 5 },
];

/**
 * Idempotently seeds missing default AppSetting rows and initial ProductCategory
 * rows (only when ProductCategory is empty) without overwriting owner edits.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 */
async function seedDefaultSettings(prisma) {
  for (const def of SETTINGS_REGISTRY) {
    await prisma.appSetting.upsert({
      where: { key: def.key },
      update: {},
      create: {
        key: def.key,
        value: def.defaultValue,
        valueType: def.valueType,
        category: def.category,
        description: def.description,
      },
    });
  }

  const categoryCount = await prisma.productCategory.count();
  if (categoryCount === 0) {
    for (const cat of DEFAULT_CATEGORIES) {
      await prisma.productCategory.create({ data: cat });
    }
  }
}

module.exports = { seedDefaultSettings };
