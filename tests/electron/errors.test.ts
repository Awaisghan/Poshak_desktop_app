import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const { AppError, ok, normalizeError } = require('../../electron/utils/errors.cjs');

describe('electron/utils/errors', () => {
  it('wraps success responses in ok envelope', () => {
    expect(ok({ count: 3 })).toEqual({ ok: true, data: { count: 3 } });
  });

  it('preserves AppError code and message', () => {
    const err = new AppError('DUPLICATE_BARCODE', 'Barcode is already assigned.');
    expect(normalizeError(err)).toEqual({
      ok: false,
      error: {
        code: 'DUPLICATE_BARCODE',
        message: 'Barcode is already assigned.',
      },
    });
  });

  it('normalizes ZodError into VALIDATION_ERROR', () => {
    const schema = z.object({ price: z.number().positive() });
    const parsed = schema.safeParse({ price: -10 });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const normalized = normalizeError(parsed.error);
      expect(normalized.ok).toBe(false);
      expect(normalized.error.code).toBe('VALIDATION_ERROR');
      expect(normalized.error.message).toContain('price');
    }
  });

  it('masks internal Error details from renderer', () => {
    const err = new Error('SQLITE_CANTOPEN: sensitive internal path');
    expect(normalizeError(err)).toEqual({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected application error occurred.',
      },
    });
  });
});
