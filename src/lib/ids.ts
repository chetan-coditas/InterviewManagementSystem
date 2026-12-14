/** Human-readable, immutable public identifiers. Sequences are per store instance. */
export function formatSequence(prefix: string, value: number, width = 4): string {
  const digits = String(value);
  const padded = digits.length >= width ? digits : digits.padStart(width, "0");
  return `${prefix}-${padded}`;
}
