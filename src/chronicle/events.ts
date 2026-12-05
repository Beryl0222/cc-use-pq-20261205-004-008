import type { Corpus, Relation } from '../corpus/corpus.js';
import { sha } from '../corpus/validate.js';
import { intersection, intersects, type Interval } from '../nlp/date.js';
import type { Claim, Extraction } from '../nlp/extract.js';
import { independent, type WitnessSet } from './independence.js';

export type EvidenceStatus = 'corroborated' | 'contradicted' | 'provisional' | 'unconfirmed';

export interface Event {
  id: string;
  subject: string;
  relation: Relation;
  status: EvidenceStatus;
  date: Interval | null;
  claims: Claim[];
  direct: string[];
  conflicting: string[];
  witnesses: WitnessSet;
  version: string;
}

function common(claims: readonly Claim[]): Interval | null {
  let result: Interval | null = claims[0]?.when ?? null;
  for (const claim of claims.slice(1)) {
    result = result && intersection(result,claim.when);
  }
  return result;
}

function confront(support: Claim[], counter: Claim[], date: Interval | null): string[] {
  if (!date && support.length > 1) {
    let earliestEnd = Infinity;
    let latestStart = -Infinity;
    for (const claim of support) {
      earliestEnd = Math.min(earliestEnd, claim.when.hi);
      latestStart = Math.max(latestStart, claim.when.lo);
    }
    return support.filter(claim => claim.when.lo > earliestEnd || claim.when.hi < latestStart)
      .map(claim => claim.id).sort();
  }
  if (!date) {
    return [];
  }
  return counter.filter(c => intersects(c.when,date)).map(c => c.id).sort();
}

export function buildEvent(id: string, claims: Claim[], threshold: number): Event {
  const first = claims[0]!;
  const positive = claims.filter(c => c.stance === 'affirmed');
  const negative = claims.filter(c => c.stance === 'negated');
  const date = common(positive);
  const conflicting = confront(positive,negative,date);
  const witnesses = independent(positive);
  const status = conflicting.length > 0 ? 'contradicted'
    : !date ? 'unconfirmed'
    : witnesses.size >= threshold ? 'corroborated' : 'provisional';
  return {
    id,subject:first.subject,relation:first.relation,status,date,claims,
    direct:positive.map(claim => claim.id).sort(),conflicting,witnesses,
    version:sha({ ids:claims.map(c => c.id).sort(),threshold }),
  };
}

export function events(corpus: Corpus, extracted: Extraction): Event[] {
  const buckets = new Map<string,Claim[]>();
  for (const claim of extracted.claims) {
    const key = claim.subject + ':' + claim.relation;
    const rows = buckets.get(key) ?? [];
    rows.push(claim);
    buckets.set(key,rows);
  }
  return Array.from(buckets,([id,rows]) => buildEvent(id,rows,corpus.minimumWitnesses))
    .sort((a,b) => (a.date?.lo ?? Infinity) - (b.date?.lo ?? Infinity) || a.id.localeCompare(b.id,'en'));
}

export function publicEvent(event: Event, threshold: number): Event | null {
  const publicClaims = event.claims.filter(claim => claim.source.access === 'public');
  return publicClaims.length ? buildEvent(event.id,publicClaims,threshold) : null;
}
