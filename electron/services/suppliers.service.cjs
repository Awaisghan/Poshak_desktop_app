const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { requireActor, runStockTxWithRetry } = require('./inventory.service.cjs');

function isDuplicateSupplierError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes('Supplier_name_lower_unique') || msg.toLowerCase().includes('supplier');
}

function serializeSupplier(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? null,
    email: row.email ?? null,
    address: row.address ?? null,
    notes: row.notes ?? null,
    isActive: row.isActive,
    invoiceCount: row._count?.purchaseInvoices ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const listSuppliersSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      name: z.string().min(1),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  search: z.string().trim().max(120).optional(),
  includeInactive: z.boolean().optional().default(false),
});

async function listSuppliers(prisma, input = {}) {
  const parsed = listSuppliersSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.includeInactive ? {} : { isActive: true }),
    ...(parsed.search
      ? {
          OR: [
            { name: { contains: parsed.search } },
            { phone: { contains: parsed.search } },
          ],
        }
      : {}),
    ...(parsed.cursor
      ? {
          OR: [
            { name: { gt: parsed.cursor.name } },
            { name: parsed.cursor.name, id: { gt: parsed.cursor.id } },
          ],
        }
      : {}),
  };

  const rows = await prisma.supplier.findMany({
    where,
    include: {
      _count: { select: { purchaseInvoices: true } },
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializeSupplier);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { name: last.name, id: last.id } : null,
  };
}

const getSupplierSchema = z.object({
  id: z.string().trim().min(1),
});

async function getSupplier(prisma, input) {
  const parsed = getSupplierSchema.parse(input);
  const row = await prisma.supplier.findUnique({
    where: { id: parsed.id },
    include: {
      _count: { select: { purchaseInvoices: true } },
      purchaseInvoices: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 25,
        select: {
          id: true,
          invoiceNo: true,
          supplierInvoiceNo: true,
          invoiceDate: true,
          status: true,
          grandTotalPaisa: true,
          createdAt: true,
        },
      },
    },
  });

  if (!row) {
    throw new AppError('NOT_FOUND', 'Supplier was not found.');
  }

  return {
    ...serializeSupplier(row),
    recentInvoices: row.purchaseInvoices.map((inv) => ({
      id: inv.id,
      invoiceNo: inv.invoiceNo ?? null,
      supplierInvoiceNo: inv.supplierInvoiceNo ?? null,
      invoiceDate: inv.invoiceDate.toISOString(),
      status: inv.status,
      grandTotalPaisa: inv.grandTotalPaisa.toString(),
      createdAt: inv.createdAt.toISOString(),
    })),
  };
}

const optionalEmailSchema = z
  .string()
  .trim()
  .max(120)
  .refine((v) => v === '' || z.string().email().safeParse(v).success, 'Invalid email address')
  .nullable()
  .optional();

const createSupplierSchema = z.object({
  name: z.string().trim().min(1, 'Supplier name is required').max(120),
  phone: z.string().trim().max(40).nullable().optional(),
  email: optionalEmailSchema,
  address: z.string().trim().max(250).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});

async function createSupplier(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = createSupplierSchema.parse(input);

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const created = await tx.supplier.create({
          data: {
            name: parsed.name,
            phone: parsed.phone?.trim() || null,
            email: parsed.email?.trim() || null,
            address: parsed.address?.trim() || null,
            notes: parsed.notes?.trim() || null,
            isActive: true,
          },
          include: {
            _count: { select: { purchaseInvoices: true } },
          },
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_CREATE',
          entityType: 'Supplier',
          entityId: created.id,
          after: serializeSupplier(created),
        });

        return serializeSupplier(created);
      });
    } catch (err) {
      if (isDuplicateSupplierError(err)) {
        throw new AppError('DUPLICATE_SUPPLIER', 'A supplier with this name already exists.');
      }
      throw err;
    }
  });
}

const updateSupplierSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1, 'Supplier name is required').max(120).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: optionalEmailSchema,
  address: z.string().trim().max(250).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  isActive: z.boolean().optional(),
});

async function updateSupplier(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = updateSupplierSchema.parse(input);

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.supplier.findUnique({
          where: { id: parsed.id },
          include: { _count: { select: { purchaseInvoices: true } } },
        });
        if (!existing) {
          throw new AppError('NOT_FOUND', 'Supplier was not found.');
        }

        const updated = await tx.supplier.update({
          where: { id: existing.id },
          data: {
            ...(parsed.name !== undefined ? { name: parsed.name } : {}),
            ...(parsed.phone !== undefined ? { phone: parsed.phone?.trim() || null } : {}),
            ...(parsed.email !== undefined ? { email: parsed.email?.trim() || null } : {}),
            ...(parsed.address !== undefined ? { address: parsed.address?.trim() || null } : {}),
            ...(parsed.notes !== undefined ? { notes: parsed.notes?.trim() || null } : {}),
            ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
          },
          include: { _count: { select: { purchaseInvoices: true } } },
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action:
            parsed.isActive === false && existing.isActive
              ? 'SUPPLIER_ARCHIVE'
              : parsed.isActive === true && !existing.isActive
                ? 'SUPPLIER_RESTORE'
                : 'SUPPLIER_UPDATE',
          entityType: 'Supplier',
          entityId: updated.id,
          before: serializeSupplier(existing),
          after: serializeSupplier(updated),
        });

        return serializeSupplier(updated);
      });
    } catch (err) {
      if (isDuplicateSupplierError(err)) {
        throw new AppError('DUPLICATE_SUPPLIER', 'A supplier with this name already exists.');
      }
      throw err;
    }
  });
}

module.exports = {
  listSuppliers,
  getSupplier,
  createSupplier,
  updateSupplier,
};
