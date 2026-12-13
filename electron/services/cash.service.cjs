const crypto = require('crypto');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { requireActor, runStockTxWithRetry } = require('./inventory.service.cjs');

async function allocateSequenceNumber(tx, sequenceName, prefix) {
  await tx.$executeRawUnsafe(
    `INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('${sequenceName}', 0);`,
  );
  const rows = await tx.$queryRawUnsafe(
    `UPDATE "DocumentSequence" SET "nextValue" = "nextValue" + 1 WHERE "name" = '${sequenceName}' RETURNING "nextValue";`,
  );
  const seq = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('INTERNAL_ERROR', `Failed to allocate ${sequenceName} number.`);
  }
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

function sha256Canonical(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function isIdempotencyUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const fields = err.meta?.driverAdapterError?.cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'clientRequestId';
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes('clientRequestId') || msg.includes('CashMovement_clientRequestId_key');
}

function todayBusinessDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeSessionTotals(session, movements) {
  let totalInPaisa = 0n;
  let totalOutPaisa = 0n;
  const byCategory = {};

  for (const m of movements) {
    if (m.direction === 'IN') {
      totalInPaisa += m.amountPaisa;
    } else {
      totalOutPaisa += m.amountPaisa;
    }
    byCategory[m.category] = (byCategory[m.category] ?? 0n) + m.amountPaisa;
  }

  const expectedClosingPaisa = session.openingFloatPaisa + totalInPaisa - totalOutPaisa;
  return {
    totalInPaisa,
    totalOutPaisa,
    expectedClosingPaisa,
    byCategory,
  };
}

function serializeMovement(m) {
  return {
    id: m.id,
    cashSessionId: m.cashSessionId,
    direction: m.direction,
    category: m.category,
    amountPaisa: m.amountPaisa.toString(),
    amountDisplay: formatPaisaToPkr(m.amountPaisa),
    reason: m.reason,
    referenceType: m.referenceType ?? null,
    referenceId: m.referenceId ?? null,
    occurredAt: m.occurredAt.toISOString(),
    actorId: m.actorId,
    actorName: m.actorName,
  };
}

function serializeSession(session, movements = []) {
  const totals = computeSessionTotals(session, movements);
  const expectedPaisa =
    session.status === 'CLOSED' && session.expectedClosingPaisa !== null
      ? session.expectedClosingPaisa
      : totals.expectedClosingPaisa;

  const breakdown = Object.entries(totals.byCategory).map(([category, paisa]) => ({
    category,
    amountPaisa: paisa.toString(),
    amountDisplay: formatPaisaToPkr(paisa),
  }));

  return {
    id: session.id,
    sessionNo: session.sessionNo,
    businessDate: session.businessDate,
    status: session.status,
    openingFloatPaisa: session.openingFloatPaisa.toString(),
    openingFloatDisplay: formatPaisaToPkr(session.openingFloatPaisa),
    totalInPaisa: totals.totalInPaisa.toString(),
    totalInDisplay: formatPaisaToPkr(totals.totalInPaisa),
    totalOutPaisa: totals.totalOutPaisa.toString(),
    totalOutDisplay: formatPaisaToPkr(totals.totalOutPaisa),
    expectedClosingPaisa: expectedPaisa.toString(),
    expectedClosingDisplay: formatPaisaToPkr(expectedPaisa),
    actualCountedPaisa:
      session.actualCountedPaisa !== null ? session.actualCountedPaisa.toString() : null,
    actualCountedDisplay:
      session.actualCountedPaisa !== null ? formatPaisaToPkr(session.actualCountedPaisa) : null,
    variancePaisa: session.variancePaisa !== null ? session.variancePaisa.toString() : null,
    varianceDisplay:
      session.variancePaisa !== null ? formatPaisaToPkr(session.variancePaisa) : null,
    openingNotes: session.openingNotes ?? null,
    closingNotes: session.closingNotes ?? null,
    openedAt: session.openedAt.toISOString(),
    closedAt: session.closedAt ? session.closedAt.toISOString() : null,
    openedByActorId: session.openedByActorId,
    openedByActorName: session.openedByActorName,
    closedByActorId: session.closedByActorId ?? null,
    closedByActorName: session.closedByActorName ?? null,
    movementCount: movements.length,
    breakdown,
    movements: movements.map(serializeMovement),
  };
}

/**
 * Automatically records an immutable CashMovement inside the caller's active transaction
 * if a CashSession is currently OPEN. If no drawer is open or amountPaisa <= 0n, it is a no-op.
 */
async function recordAutoCashMovementIfOpenInTx(
  tx,
  { direction, category, amountPaisa, reason, referenceType, referenceId, occurredAt, actor },
) {
  if (!amountPaisa || amountPaisa <= 0n) {
    return null;
  }
  const openSession = await tx.cashSession.findFirst({
    where: { status: 'OPEN' },
    select: { id: true },
  });
  if (!openSession) {
    return null;
  }

  return tx.cashMovement.create({
    data: {
      cashSessionId: openSession.id,
      direction,
      category,
      amountPaisa,
      reason,
      referenceType: referenceType ?? null,
      referenceId: referenceId ?? null,
      occurredAt: occurredAt ?? new Date(),
      actorId: actor.actorId,
      actorName: actor.actorName,
    },
  });
}

// ---------------------------------------------------------------------------
// 1. Open Daily Cash Drawer Session
// ---------------------------------------------------------------------------

const openCashSessionSchema = z.object({
  openingFloatPkr: z.string().trim().min(1).max(40),
  businessDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'businessDate must be YYYY-MM-DD')
    .optional(),
  openingNotes: z.string().trim().max(300).nullable().optional(),
});

async function openCashSession(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = openCashSessionSchema.parse(input);
  const openingFloatPaisa = parsePkrToPaisa(parsed.openingFloatPkr);
  if (openingFloatPaisa < 0n) {
    throw new AppError('VALIDATION_ERROR', 'Opening cash float cannot be negative.');
  }

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const existingOpen = await tx.cashSession.findFirst({
          where: { status: 'OPEN' },
          select: { id: true, sessionNo: true },
        });
        if (existingOpen) {
          throw new AppError(
            'CASH_SESSION_ALREADY_OPEN',
            `Cash drawer session ${existingOpen.sessionNo} is already open. Close it before opening a new one.`,
          );
        }

        const sessionNo = await allocateSequenceNumber(tx, 'CASH_SESSION', 'CSH');
        const created = await tx.cashSession.create({
          data: {
            sessionNo,
            businessDate: parsed.businessDate ?? todayBusinessDate(),
            status: 'OPEN',
            openingFloatPaisa,
            openingNotes: parsed.openingNotes?.trim() || null,
            openedByActorId: validActor.actorId,
            openedByActorName: validActor.actorName,
          },
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'CASH_SESSION_OPEN',
          entityType: 'CashSession',
          entityId: created.id,
          after: {
            sessionNo,
            businessDate: created.businessDate,
            openingFloatPaisa: openingFloatPaisa.toString(),
          },
        });

        return serializeSession(created, []);
      });
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'P2002') {
        throw new AppError(
          'CASH_SESSION_ALREADY_OPEN',
          'A cash drawer session is already open.',
        );
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Record Manual Cash-In / Cash-Out
// ---------------------------------------------------------------------------

const manualMovementSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  direction: z.enum(['IN', 'OUT']),
  amountPkr: z.string().trim().min(1).max(40),
  reason: z.string().trim().min(1, 'Reason is required').max(250),
});

async function recordManualCashMovement(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = manualMovementSchema.parse(input);
  const amountPaisa = parsePkrToPaisa(parsed.amountPkr);
  if (amountPaisa <= 0n) {
    throw new AppError('VALIDATION_ERROR', 'Cash movement amount must be greater than zero.');
  }

  const category = parsed.direction === 'IN' ? 'MANUAL_CASH_IN' : 'MANUAL_CASH_OUT';
  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        direction: parsed.direction,
        category,
        amountPaisa: amountPaisa.toString(),
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.cashMovement.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different cash movement payload.',
              );
            }
            return { movement: serializeMovement(existing), idempotentReplay: true };
          }
        }

        const openSession = await tx.cashSession.findFirst({
          where: { status: 'OPEN' },
          include: {
            movements: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
          },
        });
        if (!openSession) {
          throw new AppError(
            'NO_OPEN_CASH_SESSION',
            'No cash drawer session is currently open. Open the cash drawer first.',
          );
        }

        if (parsed.direction === 'OUT') {
          const totals = computeSessionTotals(openSession, openSession.movements);
          if (amountPaisa > totals.expectedClosingPaisa) {
            throw new AppError(
              'INSUFFICIENT_DRAWER_CASH',
              `Cash out (${formatPaisaToPkr(amountPaisa)}) exceeds current expected cash in drawer (${formatPaisaToPkr(totals.expectedClosingPaisa)}).`,
            );
          }
        }

        const created = await tx.cashMovement.create({
          data: {
            cashSessionId: openSession.id,
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            direction: parsed.direction,
            category,
            amountPaisa,
            reason: parsed.reason,
            referenceType: 'MANUAL',
            referenceId: null,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: parsed.direction === 'IN' ? 'CASH_DRAWER_IN' : 'CASH_DRAWER_OUT',
          entityType: 'CashMovement',
          entityId: created.id,
          after: {
            cashSessionId: openSession.id,
            sessionNo: openSession.sessionNo,
            direction: parsed.direction,
            category,
            amountPaisa: amountPaisa.toString(),
            reason: parsed.reason,
          },
        });

        return { movement: serializeMovement(created), idempotentReplay: false };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err)) {
        const existing = await prisma.cashMovement.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different cash movement payload.',
            );
          }
          return { movement: serializeMovement(existing), idempotentReplay: true };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 3. Close Cash Drawer Session & Reconcile Variance
// ---------------------------------------------------------------------------

const closeCashSessionSchema = z.object({
  actualCountedPkr: z.string().trim().min(1).max(40),
  closingNotes: z.string().trim().max(300).nullable().optional(),
});

async function closeCashSession(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = closeCashSessionSchema.parse(input);
  const actualCountedPaisa = parsePkrToPaisa(parsed.actualCountedPkr);
  if (actualCountedPaisa < 0n) {
    throw new AppError('VALIDATION_ERROR', 'Actual counted cash cannot be negative.');
  }

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const openSession = await tx.cashSession.findFirst({
        where: { status: 'OPEN' },
        include: {
          movements: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
        },
      });
      if (!openSession) {
        throw new AppError('NO_OPEN_CASH_SESSION', 'No open cash drawer session to close.');
      }

      const totals = computeSessionTotals(openSession, openSession.movements);
      const expectedClosingPaisa = totals.expectedClosingPaisa;
      const variancePaisa = actualCountedPaisa - expectedClosingPaisa;
      const closedAt = new Date();

      const closed = await tx.cashSession.update({
        where: { id: openSession.id },
        data: {
          status: 'CLOSED',
          expectedClosingPaisa,
          actualCountedPaisa,
          variancePaisa,
          closingNotes: parsed.closingNotes?.trim() || null,
          closedAt,
          closedByActorId: validActor.actorId,
          closedByActorName: validActor.actorName,
        },
      });

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'CASH_SESSION_CLOSE',
        entityType: 'CashSession',
        entityId: closed.id,
        before: { status: 'OPEN' },
        after: {
          sessionNo: closed.sessionNo,
          status: 'CLOSED',
          openingFloatPaisa: closed.openingFloatPaisa.toString(),
          expectedClosingPaisa: expectedClosingPaisa.toString(),
          actualCountedPaisa: actualCountedPaisa.toString(),
          variancePaisa: variancePaisa.toString(),
          closingNotes: closed.closingNotes,
        },
      });

      return serializeSession(closed, openSession.movements);
    }),
  );
}

// ---------------------------------------------------------------------------
// 4. Queries: Current Session, Session History & Session Detail
// ---------------------------------------------------------------------------

async function getCurrentCashSession(prisma) {
  const openSession = await prisma.cashSession.findFirst({
    where: { status: 'OPEN' },
    include: {
      movements: { orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }] },
    },
  });

  const lastClosed = await prisma.cashSession.findFirst({
    where: { status: 'CLOSED' },
    orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      sessionNo: true,
      businessDate: true,
      actualCountedPaisa: true,
      variancePaisa: true,
      closedAt: true,
    },
  });

  return {
    openSession: openSession ? serializeSession(openSession, openSession.movements) : null,
    lastClosedSession: lastClosed
      ? {
          id: lastClosed.id,
          sessionNo: lastClosed.sessionNo,
          businessDate: lastClosed.businessDate,
          actualCountedPaisa: (lastClosed.actualCountedPaisa ?? 0n).toString(),
          actualCountedDisplay: formatPaisaToPkr(lastClosed.actualCountedPaisa ?? 0n),
          variancePaisa: (lastClosed.variancePaisa ?? 0n).toString(),
          varianceDisplay: formatPaisaToPkr(lastClosed.variancePaisa ?? 0n),
          closedAt: lastClosed.closedAt ? lastClosed.closedAt.toISOString() : null,
        }
      : null,
  };
}

const listSessionsSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      openedAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listCashSessions(prisma, input = {}) {
  const parsed = listSessionsSchema.parse(input);
  const limit = parsed.limit;
  const cursorDate = parsed.cursor ? new Date(parsed.cursor.openedAt) : null;

  const where =
    parsed.cursor && cursorDate
      ? {
          OR: [
            { openedAt: { lt: cursorDate } },
            { openedAt: cursorDate, id: { lt: parsed.cursor.id } },
          ],
        }
      : {};

  const rows = await prisma.cashSession.findMany({
    where,
    include: {
      movements: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
    },
    orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map((s) => serializeSession(s, s.movements));
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { openedAt: last.openedAt, id: last.id } : null,
  };
}

const getSessionSchema = z.object({
  id: z.string().trim().min(1),
});

async function getCashSession(prisma, input) {
  const parsed = getSessionSchema.parse(input);
  const row = await prisma.cashSession.findUnique({
    where: { id: parsed.id },
    include: {
      movements: { orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }] },
    },
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Cash drawer session was not found.');
  }
  return serializeSession(row, row.movements);
}

module.exports = {
  computeSessionTotals,
  recordAutoCashMovementIfOpenInTx,
  openCashSession,
  recordManualCashMovement,
  closeCashSession,
  getCurrentCashSession,
  listCashSessions,
  getCashSession,
};
