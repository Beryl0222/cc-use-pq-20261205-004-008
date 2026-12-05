import { OffsetText, type Span } from './offset.js';

export interface Interval {
  lo: number;
  hi: number;
}

export interface DateHit extends Span {
  text: string;
  interval: Interval;
}

const digit = new Map(Array.from('零一二三四五六七八九').map((c,i) => [c,String(i)]));
digit.set('〇','0');

function year(value: string): number {
  return Number(Array.from(value, c => digit.get(c) ?? c).join(''));
}

export function intersects(a: Interval, b: Interval): boolean {
  return a.lo <= b.hi && b.lo <= a.hi;
}

export function intersection(a: Interval, b: Interval): Interval | null {
  return intersects(a,b) ? { lo: Math.max(a.lo,b.lo), hi: Math.min(a.hi,b.hi) } : null;
}

const YEAR = '([0-9零〇一二三四五六七八九]{4})年';
const YEAR_RANGE = new RegExp(YEAR + '(?:至|到|—|-)'+YEAR,'gu');
const ABOUT = new RegExp('(?:大约|约)'+YEAR+'|'+YEAR+'前后','gu');
const EXACT = new RegExp(YEAR,'gu');

export interface Dates {
  hits: DateHit[];
  invalid: Span[];
}

export function findDates(text: OffsetText, limit: number): Dates {
  const hits: DateHit[] = [];
  const invalid: Span[] = [];
  const consumed: Span[] = [];
  const capture = (index: number, token: string, lo: number, hi: number) => {
    const end = index + token.length;
    consumed.push({start:index,end});
    const span = text.span(index,end);
    if (lo > hi || lo < 1900 || hi > limit) {
      invalid.push(span);
      return;
    }
    hits.push({ ...span,text:text.original.slice(span.start,span.end),interval:{lo,hi} });
  };
  for (const match of text.normalized.matchAll(YEAR_RANGE)) {
    capture(match.index,match[0],year(match[1]!),year(match[2]!));
  }
  const covered = (i: number) => consumed.some(span => span.start <= i && i < span.end);
  for (const match of text.normalized.matchAll(ABOUT)) {
    if (!covered(match.index)) {
      const n = year(match[1] ?? match[2]!);
      capture(match.index,match[0],n-1,n+1);
    }
  }
  for (const match of text.normalized.matchAll(EXACT)) {
    if (!covered(match.index) && !/\d/u.test(text.normalized[match.index-1] ?? '')) {
      const n = year(match[1]!);
      capture(match.index,match[0],n,n);
    }
  }
  return { hits:hits.sort((a,b) => a.start-b.start),invalid };
}
