const SENSITIVE_KEY_PATTERN = /(password|pin|secret|token|apiKey|privateKey|passcode)/i;

/**
 * Redacts sensitive fields before persisting audit snapshots.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function sanitizeAuditData(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((item) => sanitizeAuditData(item));

  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeAuditData(v);
      }
    }
    return out;
  }

  return value;
}

function toAuditJson(value) {
  if (value === null || value === undefined) return null;
  return JSON.stringify(sanitizeAuditData(value));
}

/**
 * Appends an immutable audit log entry. Accepts either PrismaClient or a
 * transaction client (tx) so business mutations and audit records are atomic.
 *
 * @param {import('@prisma/client').PrismaClient | import('@prisma/client').Prisma.TransactionClient} db
 * @param {{
 *   actorId?: string,
 *   actorName?: string,
 *   action: string,
 *   entityType: string,
 *   entityId?: string | null,
 *   before?: unknown,
 *   after?: unknown,
 *   metadata?: unknown,
 * }} entry
 */
async function recordAudit(db, entry) {
  return db.auditLog.create({
    data: {
      actorId: entry.actorId ?? 'owner',
      actorName: entry.actorName ?? 'Shop Owner',
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      beforeJson: toAuditJson(entry.before),
      afterJson: toAuditJson(entry.after),
      metadataJson: toAuditJson(entry.metadata),
    },
  });
}

/**
 * Lists audit logs using stable (createdAt DESC, id DESC) keyset pagination.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {{
 *   limit?: number,
 *   cursor?: { createdAt: string, id: string } | null,
 *   action?: string,
 *   entityType?: string,
 * }} [query]
 */
async function listAuditLogs(prisma, query = {}) {
  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const where = {};

  if (query.action) {
    where.action = query.action;
  }
  if (query.entityType) {
    where.entityType = query.entityType;
  }

  if (query.cursor) {
    const cursorDate = new Date(query.cursor.createdAt);
    where.OR = [
      { createdAt: { lt: cursorDate } },
      {
        createdAt: cursorDate,
        id: { lt: query.cursor.id },
      },
    ];
  }

  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    items: items.map((row) => ({
      id: row.id,
      actorId: row.actorId,
      actorName: row.actorName,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      beforeJson: row.beforeJson,
      afterJson: row.afterJson,
      metadataJson: row.metadataJson,
      createdAt: row.createdAt.toISOString(),
    })),
    nextCursor:
      hasMore && last
        ? { createdAt: last.createdAt.toISOString(), id: last.id }
        : null,
  };
}

module.exports = {
  sanitizeAuditData,
  recordAudit,
  listAuditLogs,
};
