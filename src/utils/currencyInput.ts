const STRICT_PLAIN_PKR = /^\d+(\.\d{1,2})?$/;
const STRICT_GROUPED_PKR = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/;
const INTERMEDIATE_TYPING_PKR = /^(\d[\d,]*)?(\.\d{0,2})?$/;

export interface PkrValidationResult {
  valid: boolean;
  error: string | null;
  normalizedForIpc: string | null;
}

/**
 * Checks whether a string is a permitted intermediate typing state
 * (e.g. "", "4500.", "4,500.", "4500.5") without allowing scientific notation,
 * negative signs, letters, or >2 decimal places.
 */
export function isAllowedIntermediatePkrInput(raw: string): boolean {
  if (raw === '') return true;
  if (/[eE\-+a-zA-Z\s]/.test(raw)) return false;
  if ((raw.match(/\./g) ?? []).length > 1) return false;
  return INTERMEDIATE_TYPING_PKR.test(raw);
}

/**
 * Strictly validates a PKR amount string before submission.
 * Accepts: "4500", "4500.50", "4,500.50".
 * Rejects: malformed grouping ("4,50", "45,00.50"), >2 decimals, trailing dot ("4500."),
 * scientific notation, negative values, NaN, Infinity.
 */
export function validatePkrInput(raw: string, options: { required?: boolean } = {}): PkrValidationResult {
  const { required = true } = options;
  const trimmed = raw.trim();

  if (trimmed === '') {
    if (required) {
      return { valid: false, error: 'Price is required.', normalizedForIpc: null };
    }
    return { valid: true, error: null, normalizedForIpc: null };
  }

  const isStrictValid = trimmed.includes(',')
    ? STRICT_GROUPED_PKR.test(trimmed)
    : STRICT_PLAIN_PKR.test(trimmed);

  if (!isStrictValid) {
    return {
      valid: false,
      error: 'Enter a valid PKR amount (e.g. 4500, 4500.50, or 4,500.50) with at most 2 decimals.',
      normalizedForIpc: null,
    };
  }

  return {
    valid: true,
    error: null,
    normalizedForIpc: trimmed,
  };
}

/**
 * Cleans optional "Rs." / "PKR" prefix and whitespace from pasted values without
 * silently rounding decimals or fixing invalid comma grouping.
 */
export function cleanPastedPkrInput(pasted: string): string {
  return pasted.replace(/^\s*(rs\.?|pkr)\s*/i, '').trim();
}

/**
 * Safely parses a strict PKR string into BigInt paisa for live UI previews.
 * Returns null if invalid/incomplete. Backend remains authoritative.
 */
export function tryParsePkrToPaisa(raw: string): bigint | null {
  const check = validatePkrInput(raw, { required: false });
  if (!check.valid) return null;
  if (!check.normalizedForIpc) return 0n;
  const [wholeRaw, fracRaw = ''] = check.normalizedForIpc.replace(/,/g, '').split('.');
  return BigInt(wholeRaw) * 100n + BigInt(fracRaw.padEnd(2, '0'));
}

export function formatPaisaToDisplay(paisa: bigint): string {
  const sign = paisa < 0n ? '-' : '';
  const abs = paisa < 0n ? -paisa : paisa;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === 0n
    ? `${sign}PKR ${wholeFormatted}`
    : `${sign}PKR ${wholeFormatted}.${frac.toString().padStart(2, '0')}`;
}
