import type { Relation } from '../corpus/corpus.js';
import type { Interval } from '../nlp/date.js';

export interface TimelineItem {
  event: string;
  subject: string;
  relation: Relation;
  date: Interval;
}

export interface TimelineBand {
  from: number;
  to: number;
  events: TimelineItem[];
}

export function timeline(items: TimelineItem[]): TimelineBand[] {
  const sorted = [...items].sort((a,b) => a.date.lo-b.date.lo || a.date.hi-b.date.hi || a.event.localeCompare(b.event,'en'));
  const sections: TimelineBand[] = [];
  for (const item of sorted) {
    const last = sections.at(-1);
    if (last && item.date.lo <= last.to) {
      last.to = Math.max(last.to,item.date.hi);
      last.events.push(item);
    } else {
      sections.push({ from:item.date.lo,to:item.date.hi,events:[item] });
    }
  }
  return sections;
}

export interface OrderingConflict {
  first: string;
  second: string;
  reason: 'definitely_reversed' | 'overlap';
}

const lifecycle: Relation[] = ['open','move','close'];

export function diagnoseOrdering(items: TimelineItem[]): OrderingConflict[] {
  const bySubject = new Map<string,TimelineItem[]>();
  for (const item of items) {
    if (!lifecycle.includes(item.relation)) {
      continue;
    }
    const list = bySubject.get(item.subject) ?? [];
    list.push(item);
    bySubject.set(item.subject,list);
  }
  const result: OrderingConflict[] = [];
  for (const rows of bySubject.values()) {
    for (const first of rows) {
      for (const second of rows) {
        if (lifecycle.indexOf(first.relation) >= lifecycle.indexOf(second.relation) || first.date.hi < second.date.lo) {
          continue;
        }
        result.push({
          first:first.event,second:second.event,
          reason:first.date.lo > second.date.hi ? 'definitely_reversed' : 'overlap',
        });
      }
    }
  }
  return result.sort((a,b) => a.first.localeCompare(b.first,'en') || a.second.localeCompare(b.second,'en'));
}
