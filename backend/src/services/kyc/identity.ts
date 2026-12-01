/** Aadhaar / PAN helpers: validation, masking, name matching. */

// Verhoeff checksum — every real Aadhaar number passes it, so typos are caught before submission.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function isValidAadhaar(n: string) {
  if (!/^[2-9]\d{11}$/.test(n)) return false;
  let c = 0;
  [...n].reverse().forEach((ch, i) => (c = D[c][P[i % 8][Number(ch)]]));
  return c === 0;
}

export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;

export const maskAadhaar = (last4: string) => (last4 ? `XXXX XXXX ${last4}` : "");

function tokens(name: string) {
  return name
    .toUpperCase()
    .replace(/[^A-Z ]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !["MR", "MRS", "MS", "SHRI", "SMT", "KUMARI", "DR"].includes(t));
}

/**
 * 0–100 similarity between two person names: word overlap, where an initial ("R") matches a
 * word starting with it. "RAHUL KUMAR" vs "RAHUL KUMAR SHARMA" → 67; identical → 100.
 */
export function nameMatchScore(a: string, b: string) {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.length || !y.length) return 0;
  const used = new Set<number>();
  let matched = 0;
  for (const t of x) {
    const i = y.findIndex((u, j) => !used.has(j) && (u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u))));
    if (i >= 0) {
      used.add(i);
      matched++;
    }
  }
  return Math.round((matched / (x.length + y.length - matched)) * 100);
}

export const NAME_MATCH_THRESHOLD = 60;
