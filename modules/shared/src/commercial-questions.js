export const MAX_COMMERCIAL_QUESTIONS = 15;

/**
 * Read the structured VND-L08 section of a handoff, in its original order.
 * Legacy prose is kept as history.
 * @param {unknown} summary
 * @returns {string[]}
 */
export function commercialQuestions(summary) {
  if (typeof summary !== 'string') return [];
  const match = /^Motivo: [^\n]+\nPendências comerciais: ([^\n]+)\n/u.exec(
    summary.trim(),
  );
  if (!match) return [];
  try {
    const items = JSON.parse(match[1]);
    if (
      Array.isArray(items) &&
      items.length <= MAX_COMMERCIAL_QUESTIONS &&
      items.every((item) => typeof item === 'string' && item.trim())
    ) {
      return items;
    }
  } catch {
    // Keep malformed and older summaries readable as history.
  }
  return [];
}
