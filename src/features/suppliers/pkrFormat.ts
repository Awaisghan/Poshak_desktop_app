/**
 * Integer-paisa / BigInt-safe PKR parsing and formatting helpers for UI previews.
 * Never uses floating-point arithmetic for monetary calculations.
 */
export function parsePkrInputToPaisa(raw: string): bigint | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed) return 0n;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ''] = trimmed.split('.');
  const paddedFrac = (frac + '00').slice(0, 2);
  return BigInt(whole) * 100n + BigInt(paddedFrac);
}

export function formatPaisaToDisplay(paisa: bigint): string {
  const neg = paisa < 0n;
  const abs = neg ? -paisa : paisa;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const suffix = frac > 0n ? `.${frac.toString().padStart(2, '0')}` : '';
  return `${neg ? '-' : ''}Rs. ${wholeStr}${suffix}`;
}
