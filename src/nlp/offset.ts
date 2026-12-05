export interface Span {
  start: number;
  end: number;
}

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const words = new Intl.Segmenter('zh', { granularity: 'word' });

export function normalize(text: string): string {
  return Array.from(graphemes.segment(text), item => item.segment.normalize('NFKC').toLowerCase()).join('');
}

export class OffsetText {
  readonly normalized: string;
  private readonly units: Span[] = [];

  constructor(readonly original: string) {
    const parts: string[] = [];
    for (const { segment, index } of graphemes.segment(original)) {
      const cooked = segment.normalize('NFKC').toLowerCase();
      parts.push(cooked);
      const span = { start: index, end: index + segment.length };
      for (let i = 0; i < cooked.length; i++) {
        this.units.push(span);
      }
    }
    this.normalized = parts.join('');
  }

  span(start: number, end: number): Span {
    const first = this.units[start];
    const last = this.units[end - 1];
    if (!first || !last || end <= start) {
      throw new RangeError('文本范围不存在');
    }
    return { start: first.start, end: last.end };
  }

  tokens(): string[] {
    return Array.from(words.segment(this.normalized))
      .filter(item => item.isWordLike)
      .flatMap(item => /\p{Script=Han}/u.test(item.segment) ? Array.from(item.segment) : [item.segment]);
  }
}

export function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}

export interface Clause extends Span {
  text: string;
}

export function clauses(raw: string): Clause[] {
  const clauses: Clause[] = [];
  const re = /[^。！？；;!?]+/gu;
  for (const word of raw.matchAll(re)) {
    const value = word[0].trim();
    if (value) {
      const start = word.index + word[0].indexOf(value);
      clauses.push({ text: value, start, end: start + value.length });
    }
  }
  return clauses;
}
