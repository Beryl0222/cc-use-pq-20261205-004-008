import type { Corpus } from '../corpus/corpus.js';
import { sha } from '../corpus/validate.js';
import { events, type Event } from '../chronicle/events.js';
import { extract } from '../nlp/extract.js';
import { inspectDecisions, type Decision } from './decision.js';

interface Change {
  event: string;
  before: string | null;
  after: string | null;
  datesChanged: boolean;
  witnessDelta: number;
  added: string[];
  removed: string[];
}

function evidence(event: Event | undefined): Set<string> {
  return new Set(event?.claims.map(item=>item.id));
}

export function compareCorpora(before: Corpus, after: Corpus, choices: Decision[]) {
  const left=events(before,extract(before));
  const right=events(after,extract(after));
  const old=new Map(left.map(item=>[item.id,item]));
  const next=new Map(right.map(item=>[item.id,item]));
  const ids=new Set([...old.keys(),...next.keys()]);
  const changes: Change[]=[];
  for (const event of [...ids].sort()) {
    const a=old.get(event);
    const b=next.get(event);
    if (a?.version===b?.version) {
      continue;
    }
    const previous=evidence(a);
    const current=evidence(b);
    changes.push({
      event,before:a?.status ?? null,after:b?.status ?? null,
      datesChanged:sha(a?.date ?? null)!==sha(b?.date ?? null),
      witnessDelta:(b?.witnesses.size ?? 0)-(a?.witnesses.size ?? 0),
      added:[...current].filter(id=>!previous.has(id)).sort(),
      removed:[...previous].filter(id=>!current.has(id)).sort(),
    });
  }
  return {archive:after.archive,changes,decisions:inspectDecisions(right,choices)};
}
