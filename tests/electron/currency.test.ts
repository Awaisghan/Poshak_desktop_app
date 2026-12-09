import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';
import {
  cleanPastedPkrInput,
  isAllowedIntermediatePkrInput,
  validatePkrInput,
} from '../../src/utils/currencyInput';

const require = createRequire(import.meta.url);
const {
  MAX_PAISA,
  parsePkrToPaisa,
  parsePaisaString,
  assertPaisaBounds,
  serializePaisa,
  formatPaisaToPkr,
  applyBasisPoints,
} = require('../../electron/utils/currency.cjs');

describe('electron/utils/currency (BigInt paisa)', () => {
  it('parses PKR strings and numbers without floating-point drift', () => {
    expect(parsePkrToPaisa('4500')).toBe(450000n);
    expect(parsePkrToPaisa('4500.50')).toBe(450050n);
    expect(parsePkrToPaisa('19.99')).toBe(1999n);
    expect(parsePkrToPaisa('1,250.5')).toBe(125050n);
    expect(parsePkrToPaisa('4,500.50')).toBe(450050n);
    expect(parsePkrToPaisa(100)).toBe(10000n);
    expect(parsePkrToPaisa(4500.5)).toBe(450050n);
    expect(parsePkrToPaisa(19.99)).toBe(1999n);
    expect(parsePkrToPaisa('0')).toBe(0n);
  });

  it('rejects malformed comma grouping, >2 decimals, NaN, Infinity, scientific notation, and overflow', () => {
    expect(() => parsePkrToPaisa('4,50')).toThrow();
    expect(() => parsePkrToPaisa('45,00.50')).toThrow();
    expect(() => parsePkrToPaisa(',500')).toThrow();
    expect(() => parsePkrToPaisa('10.123')).toThrow();
    expect(() => parsePkrToPaisa(10.123)).toThrow();
    expect(() => parsePkrToPaisa(NaN)).toThrow();
    expect(() => parsePkrToPaisa(Infinity)).toThrow();
    expect(() => parsePkrToPaisa(-Infinity)).toThrow();
    expect(() => parsePkrToPaisa(1e-7)).toThrow();
    expect(() => parsePkrToPaisa(1e21)).toThrow();
    expect(() => parsePkrToPaisa('1e5')).toThrow();
    expect(() => parsePkrToPaisa('-10.00')).toThrow();
    expect(parsePkrToPaisa('-10.00', { allowNegative: true })).toBe(-1000n);
    expect(() => assertPaisaBounds(MAX_PAISA + 1n)).toThrow('exceeds supported financial bounds');
  });

  it('handles intermediate CurrencyInput editing states and strict submit validation', () => {
    expect(isAllowedIntermediatePkrInput('')).toBe(true);
    expect(isAllowedIntermediatePkrInput('4500.')).toBe(true);
    expect(isAllowedIntermediatePkrInput('4,500.')).toBe(true);
    expect(isAllowedIntermediatePkrInput('4500.555')).toBe(false);
    expect(isAllowedIntermediatePkrInput('1e5')).toBe(false);
    expect(isAllowedIntermediatePkrInput('-100')).toBe(false);

    expect(validatePkrInput('4500.').valid).toBe(false);
    expect(validatePkrInput('4,50').valid).toBe(false);
    expect(validatePkrInput('45,00.50').valid).toBe(false);
    expect(validatePkrInput('4,500.50')).toEqual({
      valid: true,
      error: null,
      normalizedForIpc: '4,500.50',
    });
    expect(cleanPastedPkrInput('  Rs. 4,500.50 ')).toBe('4,500.50');
  });

  it('serializes and formats BigInt paisa safely', () => {
    expect(serializePaisa(450050n)).toBe('450050');
    expect(parsePaisaString('450050')).toBe(450050n);
    expect(formatPaisaToPkr(450050n)).toBe('4,500.50');
    expect(formatPaisaToPkr(-505n)).toBe('-5.05');
  });

  it('applies basis points with integer half-up rounding', () => {
    // 10% (1000 bps) of 1005 paisa = 100.5 -> 101 paisa
    expect(applyBasisPoints(1005n, 1000n)).toBe(101n);
    // 10% of 1004 paisa = 100.4 -> 100 paisa
    expect(applyBasisPoints(1004n, 1000n)).toBe(100n);
  });
});
