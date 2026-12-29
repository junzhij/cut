export interface SearchableCommandItem {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords: string;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/**
 * Scores a command item against a whitespace-separated multi-token query.
 * Returns -1 when any token fails to match, or a positive relevance score
 * prioritizing exact/prefix label matches over keyword/detail matches.
 */
export function scoreCommandMatch(item: SearchableCommandItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;

  const label = item.label.toLowerCase();
  const detail = (item.detail ?? "").toLowerCase();
  const group = item.group.toLowerCase();
  const keywords = item.keywords.toLowerCase();
  const keywordWords = keywords.split(/\s+/).filter(Boolean);
  const combined = `${label} ${detail} ${group} ${keywords}`;

  for (const tok of tokens) {
    if (!combined.includes(tok)) return -1;
  }

  let score = 0;

  if (label === q) {
    score += 1000;
  } else if (label.startsWith(q)) {
    score += 620;
  } else if (label.includes(q)) {
    score += 360;
  }

  for (const tok of tokens) {
    if (label.startsWith(tok)) {
      score += 180;
    } else if (label.includes(tok)) {
      score += 120;
    } else if (keywordWords.some((kw) => kw === tok)) {
      score += 95;
    } else if (keywordWords.some((kw) => kw.startsWith(tok))) {
      score += 70;
    } else if (detail.includes(tok)) {
      score += 45;
    } else if (group.includes(tok)) {
      score += 30;
    } else {
      score += 20;
    }
  }

  // Slight tie-breaker preferring tighter, more concise labels
  score -= Math.min(25, Math.floor(item.label.length / 4));

  return Math.max(1, score);
}

/**
 * Filters commands by query. Preserves natural group ordering when query is
 * empty, and ranks highest-relevance matches first when searching.
 */
export function filterAndRankCommands<T extends SearchableCommandItem>(
  items: readonly T[],
  rawQuery: string,
): T[] {
  const q = rawQuery.trim();
  if (!q) return [...items];

  const scored: Array<{ item: T; score: number; index: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const score = scoreCommandMatch(item, q);
    if (score >= 0) {
      scored.push({ item, score, index: i });
    }
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((entry) => entry.item);
}

/**
 * Splits `text` into non-overlapping matched / unmatched segments for search
 * result highlighting. Safe for CJK text and arbitrary regex metacharacters.
 */
export function splitHighlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  if (!text) return [];
  const tokens = Array.from(
    new Set(
      rawQuery
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((tok) => tok.length > 0),
    ),
  );
  if (tokens.length === 0) return [{ text, match: false }];

  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];

  for (const tok of tokens) {
    let start = 0;
    while (start < lower.length) {
      const idx = lower.indexOf(tok, start);
      if (idx === -1) break;
      ranges.push([idx, idx + tok.length]);
      start = idx + tok.length;
    }
  }

  if (ranges.length === 0) return [{ text, match: false }];

  ranges.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : b[1] - a[1]));

  const merged: Array<[number, number]> = [];
  for (const [s, e] of ranges) {
    const prev = merged[merged.length - 1];
    if (!prev || s > prev[1]) {
      merged.push([s, e]);
    } else if (e > prev[1]) {
      prev[1] = e;
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) {
      segments.push({ text: text.slice(cursor, s), match: false });
    }
    segments.push({ text: text.slice(s, e), match: true });
    cursor = e;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }

  return segments;
}
