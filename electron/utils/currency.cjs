const { AppError } = require('./errors.cjs');

const MAX_PAISA = 999_999_999_999n; // ~10 billion PKR
const MIN_PAISA = -999_999_999_999n;
const PKR_PLAIN_PATTERN = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;
const PKR_GROUPED_PATTERN = /^(-)?(\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/;
const PAISA_STRING_PATTERN = /^(-)?(\d+)$/;

/**
 * Parses a PKR amount (string or finite number) into integer paisa (BigInt)
 * using string splitting so floating-point precision errors never occur.
 * Accepts plain digits ("4500.50") or properly grouped thousands ("4,500.50")
 * and rejects malformed comma grouping ("4,50", "45,00.50").
 *
 * @param {string | number} input
 * @param {{ allowNegative?: boolean }} [options]
 * @returns {bigint}
 */
function parsePkrToPaisa(input, options = {}) {
  const { allowNegative = false } = options;

  let raw;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new AppError('INVALID_AMOUNT', 'Amount must be a finite number.');
    }
    raw = String(input);
  } else if (typeof input === 'string') {
    raw = input.trim();
  } else {
    throw new AppError('INVALID_AMOUNT', 'Amount must be a string or number.');
  }

  const match = raw.includes(',') ? PKR_GROUPED_PATTERN.exec(raw) : PKR_PLAIN_PATTERN.exec(raw);
  if (!match) {
    throw new AppError(
      'INVALID_AMOUNT',
      'Amount must be a valid PKR number (e.g. 4500, 4500.50, or 4,500.50) with at most 2 decimal places.',
    );
  }

  const isNegative = Boolean(match[1]);
  if (isNegative && !allowNegative) {
    throw new AppError('INVALID_AMOUNT', 'Negative amounts are not allowed.');
  }

  const whole = BigInt(match[2].replace(/,/g, ''));
  const frac = BigInt((match[3] ?? '').padEnd(2, '0'));
  const magnitude = whole * 100n + frac;
  const paisa = isNegative ? -magnitude : magnitude;

  assertPaisaBounds(paisa, allowNegative);
  return paisa;
}

/**
 * Parses a canonical integer paisa string (e.g. "450050") into BigInt.
 *
 * @param {string} value
 * @param {{ allowNegative?: boolean }} [options]
 * @returns {bigint}
 */
function parsePaisaString(value, options = {}) {
  const { allowNegative = false } = options;
  if (typeof value !== 'string' || !PAISA_STRING_PATTERN.test(value.trim())) {
    throw new AppError('INVALID_AMOUNT', 'Paisa value must be an integer string.');
  }

  const paisa = BigInt(value.trim());
  assertPaisaBounds(paisa, allowNegative);
  return paisa;
}

/**
 * Validates paisa bounds to prevent overflow or malformed values.
 *
 * @param {bigint} paisa
 * @param {boolean} [allowNegative=false]
 */
function assertPaisaBounds(paisa, allowNegative = false) {
  if (typeof paisa !== 'bigint') {
    throw new AppError('INVALID_AMOUNT', 'Paisa value must be a BigInt.');
  }
  if (!allowNegative && paisa < 0n) {
    throw new AppError('INVALID_AMOUNT', 'Negative paisa amount is not allowed.');
  }
  if (paisa > MAX_PAISA || paisa < MIN_PAISA) {
    throw new AppError('AMOUNT_OVERFLOW', 'Amount exceeds supported financial bounds.');
  }
}

/**
 * Serializes BigInt paisa to a canonical integer string for IPC and Audit JSON.
 *
 * @param {bigint} paisa
 * @returns {string}
 */
function serializePaisa(paisa) {
  if (typeof paisa !== 'bigint') {
    throw new AppError('INVALID_AMOUNT', 'Paisa value must be a BigInt.');
  }
  return paisa.toString();
}

/**
 * Formats integer paisa as a human-readable PKR string (e.g. "1,250.50").
 *
 * @param {bigint} paisa
 * @returns {string}
 */
function formatPaisaToPkr(paisa) {
  if (typeof paisa !== 'bigint') {
    throw new AppError('INVALID_AMOUNT', 'Paisa value must be a BigInt.');
  }
  const sign = paisa < 0n ? '-' : '';
  const abs = paisa < 0n ? -paisa : paisa;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${wholeFormatted}.${frac}`;
}

/**
 * Applies a basis-points rate (0..10000, where 100 bps = 1%) to a non-negative paisa amount
 * using integer half-up rounding.
 *
 * @param {bigint} amountPaisa
 * @param {bigint} bps
 * @returns {bigint}
 */
function applyBasisPoints(amountPaisa, bps) {
  assertPaisaBounds(amountPaisa, false);
  if (typeof bps !== 'bigint' || bps < 0n || bps > 10_000n) {
    throw new AppError('INVALID_RATE', 'Basis points must be between 0 and 10000.');
  }
  return (amountPaisa * bps + 5_000n) / 10_000n;
}

module.exports = {
  MAX_PAISA,
  MIN_PAISA,
  parsePkrToPaisa,
  parsePaisaString,
  assertPaisaBounds,
  serializePaisa,
  formatPaisaToPkr,
  applyBasisPoints,
};
