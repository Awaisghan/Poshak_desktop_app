const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const {
  getAuthStatus,
  setupOwner,
  loginOwner,
  logoutOwner,
  changeOwnerPassword,
} = require('../services/auth.service.cjs');

const setupOwnerSchema = z.object({
  email: z.string().min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
  confirmPassword: z.string().min(1, 'Password confirmation is required'),
});

const loginSchema = z.object({
  email: z.string().min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(1, 'New password is required'),
  confirmPassword: z.string().min(1, 'Password confirmation is required'),
});

/**
 * Registers authentication IPC handlers.
 * Only get-status, setup-owner, and login are public; logout and change-password
 * require an active authenticated session.
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} ctx
 */
function registerAuthIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:auth:get-status', { requireAuth: false }, async (_input, event) => {
    const { prisma } = getDatabase();
    return getAuthStatus(prisma, sessionStore, event);
  });

  registerIpc(
    'poshak:auth:setup-owner',
    { requireAuth: false, schema: setupOwnerSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return setupOwner(prisma, sessionStore, { ...input, event });
    },
  );

  registerIpc(
    'poshak:auth:login',
    { requireAuth: false, schema: loginSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return loginOwner(prisma, sessionStore, { ...input, event });
    },
  );

  registerIpc('poshak:auth:logout', { requireAuth: true }, async () => {
    const { prisma } = getDatabase();
    return logoutOwner(prisma, sessionStore);
  });

  registerIpc(
    'poshak:auth:change-password',
    { requireAuth: true, schema: changePasswordSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return changeOwnerPassword(prisma, sessionStore, input);
    },
  );
}

module.exports = { registerAuthIpc };
