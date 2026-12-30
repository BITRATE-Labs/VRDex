// Step the final component of numeric versions. Named releases and
// measurements can still be entered manually.
export function stepVersion(value: string, direction: 1 | -1) {
  if (value === "") return direction === 1 ? "1" : null;
  const parts = /^([vV]?(?:\d+\.)*)(\d+)$/.exec(value);
  if (!parts) return null;
  const [, prefix, digits] = parts;
  const next = BigInt(digits) + BigInt(direction);
  if (next < 0n) return null;
  const result = prefix + String(next).padStart(digits.startsWith("0") ? digits.length : 1, "0");
  return result.length <= 80 ? result : null;
}

export function storeLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
