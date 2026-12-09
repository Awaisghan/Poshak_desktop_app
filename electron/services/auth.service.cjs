const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { recordAudit } = require('./audit.service.cjs');

const BCRYPT_COST = 12;
const MIN_PASSWORD_LENGTH = 12;
const MAX_BCRYPT_BYTES = 72;

const emailSchema = z
  .string({ required_error: 'Email is required.' })
  .trim()
  .toLowerCase()
  .email('Please enter a valid email address.')
  .max(254, 'Email address is too long.');

/**
 * Normalizes an email address (trim + lowercase) and validates its format.
 *
 * @param {string} rawEmail
 * @returns {string}
 */
function normalizeEmail(rawEmail) {
  return emailSchema.parse(rawEmail);
}

/**
 * Enforces POSHAK password policy and bcrypt's 72-byte UTF-8 limit.
 *
 * @param {string} password
 * @returns {string}
 */
function validatePasswordPolicy(password) {
  if (typeof password !== 'string') {
    throw new AppError('VALIDATION_ERROR', 'Password must be a string.');
  }
  if (password.includes('\0')) {
    throw new AppError('VALIDATION_ERROR', 'Password contains unsupported characters.');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    );
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_BCRYPT_BYTES) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Password must not exceed ${MAX_BCRYPT_BYTES} UTF-8 bytes.`,
    );
  }
  if (!/[A-Z]/.test(password)) {
    throw new AppError('VALIDATION_ERROR', 'Password must include at least one uppercase letter.');
  }
  if (!/[a-z]/.test(password)) {
    throw new AppError('VALIDATION_ERROR', 'Password must include at least one lowercase letter.');
  }
  if (!/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Password must include at least one number or special character.',
    );
  }
  return password;
}

/**
 * Progressive lockout schedule persisted in SQLite.
 *
 * @param {number} failedAttempts
 * @returns {number} Lockout duration in milliseconds
 */
function computeLockoutDurationMs(failedAttempts) {
  if (failedAttempts >= 8) return 5 * 60 * 1000;
  if (failedAttempts >= 5) return 60 * 1000;
  if (failedAttempts >= 3) return 15 * 1000;
  return 0;
}

/**
 * Returns current setup and authentication state from main-process state only.
 * When an IPC event is provided, authentication is true only if the calling
 * webContents/frame is authorized by the active session.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {ReturnType<import('./session.service.cjs').createSessionStore>} sessionStore
 * @param {unknown} [event]
 */
async function getAuthStatus(prisma, sessionStore, event) {
  const count = await prisma.ownerAccount.count();
  const session = sessionStore.getSession();
  const authorized =
    session !== null && (event === undefined || sessionStore.isAuthorizedEvent(event));

  return {
    isSetupComplete: count > 0,
    authenticated: authorized,
    user: authorized && session ? { email: session.email } : null,
  };
}

let setupInFlight = Promise.resolve();

/**
 * Atomically creates the single owner account if none exists yet.
 * Serialized to prevent simultaneous setup requests from creating multiple accounts.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {ReturnType<import('./session.service.cjs').createSessionStore>} sessionStore
 * @param {{ email: string, password: string, confirmPassword: string, event?: unknown }} input
 */
async function setupOwner(prisma, sessionStore, input) {
  const normalizedEmail = normalizeEmail(input.email);
  validatePasswordPolicy(input.password);

  if (input.password !== input.confirmPassword) {
    throw new AppError('VALIDATION_ERROR', 'Password and confirmation do not match.');
  }

  const runSetup = setupInFlight.then(async () => {
    const existingCount = await prisma.ownerAccount.count();
    if (existingCount > 0) {
      throw new AppError('ACCOUNT_ALREADY_EXISTS', 'Owner account has already been configured.');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);

    const account = await prisma.$transaction(async (tx) => {
      const countInsideTx = await tx.ownerAccount.count();
      if (countInsideTx > 0) {
        throw new AppError('ACCOUNT_ALREADY_EXISTS', 'Owner account has already been configured.');
      }

      const created = await tx.ownerAccount.create({
        data: {
          email: normalizedEmail,
          passwordHash,
          lastLoginAt: new Date(),
        },
      });

      await recordAudit(tx, {
        actorId: created.id,
        actorName: created.email,
        action: 'OWNER_SETUP_COMPLETED',
        entityType: 'OwnerAccount',
        entityId: created.id,
        after: { email: created.email },
      });

      return created;
    });

    sessionStore.startSession({
      accountId: account.id,
      email: account.email,
      event: input.event,
    });

    return { email: account.email };
  });

  setupInFlight = runSetup.catch(() => {});
  return runSetup;
}

/**
 * Authenticates the shop owner in Electron main process with persistent lockout.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {ReturnType<import('./session.service.cjs').createSessionStore>} sessionStore
 * @param {{ email: string, password: string, event?: unknown, now?: Date }} input
 */
async function loginOwner(prisma, sessionStore, input) {
  const now = input.now ?? new Date();
  let normalizedEmail;
  try {
    normalizedEmail = normalizeEmail(input.email);
  } catch {
    throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  if (
    typeof input.password !== 'string' ||
    input.password.length === 0 ||
    input.password.includes('\0') ||
    Buffer.byteLength(input.password, 'utf8') > MAX_BCRYPT_BYTES
  ) {
    throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const account = await prisma.ownerAccount.findUnique({
    where: { email: normalizedEmail },
  });

  if (!account) {
    throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  if (account.lockedUntil && account.lockedUntil.getTime() > now.getTime()) {
    const remainingSeconds = Math.ceil((account.lockedUntil.getTime() - now.getTime()) / 1000);
    throw new AppError(
      'ACCOUNT_LOCKED',
      `Too many failed login attempts. Please wait ${remainingSeconds} second(s) before trying again.`,
    );
  }

  const isMatch = await bcrypt.compare(input.password, account.passwordHash);

  if (!isMatch) {
    await prisma.$transaction(async (tx) => {
      const nextAttempts = account.failedLoginAttempts + 1;
      const lockMs = computeLockoutDurationMs(nextAttempts);
      const lockedUntil = lockMs > 0 ? new Date(now.getTime() + lockMs) : null;

      await tx.ownerAccount.update({
        where: { id: account.id },
        data: {
          failedLoginAttempts: nextAttempts,
          lockedUntil,
        },
      });

      await recordAudit(tx, {
        actorId: account.id,
        actorName: account.email,
        action: 'LOGIN_FAILED',
        entityType: 'OwnerAccount',
        entityId: account.id,
        after: {
          failedLoginAttempts: nextAttempts,
          locked: lockMs > 0,
        },
      });
    });

    throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  await prisma.$transaction(async (tx) => {
    await tx.ownerAccount.update({
      where: { id: account.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: now,
      },
    });

    await recordAudit(tx, {
      actorId: account.id,
      actorName: account.email,
      action: 'LOGIN_SUCCEEDED',
      entityType: 'OwnerAccount',
      entityId: account.id,
    });
  });

  sessionStore.startSession({
    accountId: account.id,
    email: account.email,
    event: input.event,
  });

  return { email: account.email };
}

/**
 * Invalidates the active session and records LOGOUT audit event.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {ReturnType<import('./session.service.cjs').createSessionStore>} sessionStore
 */
async function logoutOwner(prisma, sessionStore) {
  const session = sessionStore.getSession();
  sessionStore.invalidateSession();

  if (session) {
    await recordAudit(prisma, {
      actorId: session.accountId,
      actorName: session.email,
      action: 'LOGOUT',
      entityType: 'OwnerAccount',
      entityId: session.accountId,
    });
  }

  return { loggedOut: true };
}

/**
 * Changes the owner password after verifying current password, then invalidates
 * the session so fresh login is required.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {ReturnType<import('./session.service.cjs').createSessionStore>} sessionStore
 * @param {{ currentPassword: string, newPassword: string, confirmPassword: string }} input
 */
async function changeOwnerPassword(prisma, sessionStore, input) {
  const session = sessionStore.getSession();
  if (!session) {
    throw new AppError('UNAUTHORIZED', 'Authentication required.');
  }

  validatePasswordPolicy(input.newPassword);
  if (input.newPassword !== input.confirmPassword) {
    throw new AppError('VALIDATION_ERROR', 'New password and confirmation do not match.');
  }
  if (input.newPassword === input.currentPassword) {
    throw new AppError(
      'VALIDATION_ERROR',
      'New password must be different from your current password.',
    );
  }

  const account = await prisma.ownerAccount.findUnique({
    where: { id: session.accountId },
  });
  if (!account) {
    sessionStore.invalidateSession();
    throw new AppError('UNAUTHORIZED', 'Authentication required.');
  }

  const currentValid =
    typeof input.currentPassword === 'string' &&
    Buffer.byteLength(input.currentPassword, 'utf8') <= MAX_BCRYPT_BYTES &&
    (await bcrypt.compare(input.currentPassword, account.passwordHash));

  if (!currentValid) {
    throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect.');
  }

  const newHash = await bcrypt.hash(input.newPassword, BCRYPT_COST);

  await prisma.$transaction(async (tx) => {
    await tx.ownerAccount.update({
      where: { id: account.id },
      data: {
        passwordHash: newHash,
        passwordChangedAt: new Date(),
      },
    });

    await recordAudit(tx, {
      actorId: account.id,
      actorName: account.email,
      action: 'PASSWORD_CHANGED',
      entityType: 'OwnerAccount',
      entityId: account.id,
    });
  });

  // Invalidate active session to require fresh login with the new password
  sessionStore.invalidateSession();
  return { requireFreshLogin: true };
}

module.exports = {
  BCRYPT_COST,
  MIN_PASSWORD_LENGTH,
  MAX_BCRYPT_BYTES,
  normalizeEmail,
  validatePasswordPolicy,
  computeLockoutDurationMs,
  getAuthStatus,
  setupOwner,
  loginOwner,
  logoutOwner,
  changeOwnerPassword,
};
