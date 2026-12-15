// Turn a PDF page's text items into sentences to speak, keeping a map back to
// the items so the sentence being spoken can be highlighted on the page.

// Lower-case words that end with a full stop without ending the sentence.
const ABBREVIATIONS = new Set([
  "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "mt", "vs", "etc", "e.g", "i.e",
  "fig", "figs", "eq", "eqs", "no", "nos", "vol", "pp", "p", "al", "cf", "approx",
  "dept", "inc", "ltd", "co", "corp", "jan", "feb", "mar", "apr", "jun", "jul",
  "aug", "sep", "sept", "oct", "nov", "dec", "sec", "ch", "ed", "eds", "rev",
]);

const MAX_CHARS = 320;   // longer sentences are cut at a comma or semicolon to keep the first audio quick

/**
 * Join the items as pdf.js lays them out: each item's text, plus a newline
 * where a line ends. `spans[i]` is item i's [start, end) in the joined text.
 * @param {{str: string, hasEOL?: boolean}[]} items text items that have `str`
 */
export function pageText(items) {
  let text = "";
  const spans = [];
  const breaks = [];   // offsets where a heading line ends: a sentence ends there too
  let lineStart = 0, lineHeight = 0;
  items.forEach((item, i) => {
    const start = text.length;
    text += item.str;
    spans.push([start, text.length]);
    if (item.str.trim()) lineHeight = Math.max(lineHeight, item.height || 0);
    if (!item.hasEOL && i < items.length - 1) return;
    // A line set noticeably larger than the next line is a heading ("Chapter 1").
    const next = items.slice(i + 1).find((it) => it.str.trim());
    if (next && lineHeight > (next.height || 0) * 1.15 && text.length - lineStart < 120) breaks.push(text.length);
    if (item.hasEOL) text += "\n";
    lineStart = text.length;
    lineHeight = 0;
  });
  return { text, spans, breaks };
}

/**
 * Split text into sentence ranges: [{start, end}] (trimmed, no empty or number-only ones).
 * `breaks` are extra offsets where a sentence must end, such as after a heading.
 */
export function splitSentences(text, breaks = []) {
  const ranges = [];
  let start = 0;
  const pending = [...breaks].sort((a, b) => a - b);
  const re = /[.!?…]+["'”’)\]]*(?=\s|$)/g;
  const flushBreaks = (upTo) => {
    while (pending.length && pending[0] <= upTo) {
      const b = pending.shift();
      if (b > start) { pushRange(ranges, text, start, b); start = b; }
    }
  };
  let m;
  while ((m = re.exec(text))) {
    flushBreaks(m.index);
    const end = m.index + m[0].length;
    if (m[0].startsWith(".") && m[0].length === 1) {
      const word = (text.slice(start, m.index).match(/([A-Za-z.]+)$/) || ["", ""])[1];
      if (ABBREVIATIONS.has(word.toLowerCase())) continue;   // Mr. Bennet, e.g. this
      if (/^[A-Z]$/.test(word)) continue;                     // an initial: J. Austen
    }
    const next = text.slice(end).match(/^\s+(\S)/);
    if (next && /[a-z,;]/.test(next[1])) continue;            // continues in lower case
    pushRange(ranges, text, start, end);
    start = end;
  }
  flushBreaks(text.length);
  pushRange(ranges, text, start, text.length);
  return ranges;
}

function pushRange(ranges, text, start, end) {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (end <= start || !/\p{L}/u.test(text.slice(start, end))) return;   // page numbers, rules
  // cut long sentences at the last comma/semicolon before MAX_CHARS
  while (end - start > MAX_CHARS) {
    const window = text.slice(start, start + MAX_CHARS);
    const cut = Math.max(window.lastIndexOf("; "), window.lastIndexOf(", "), window.lastIndexOf(": "));
    if (cut < MAX_CHARS / 3) break;
    ranges.push({ start, end: start + cut + 1 });
    start += cut + 2;
  }
  ranges.push({ start, end });
}

/** What to say for a range: line-end hyphens joined, whitespace collapsed. */
export function speechText(text, { start, end }) {
  return text.slice(start, end)
    .replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Which part of which item a range covers: [{item, from, to}] with offsets
 * local to the item's string.
 */
export function rangeToItems(spans, { start, end }) {
  const parts = [];
  for (let i = 0; i < spans.length; i++) {
    const [a, b] = spans[i];
    if (b <= start || a >= end || a === b) continue;
    parts.push({ item: i, from: Math.max(start, a) - a, to: Math.min(end, b) - a });
  }
  return parts;
}

/** Index of the sentence containing (or first after) character `offset`. */
export function sentenceAt(ranges, offset) {
  const i = ranges.findIndex((r) => r.end > offset);
  return i === -1 ? ranges.length - 1 : i;
}
