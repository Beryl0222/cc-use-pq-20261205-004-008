import type { Corpus, Relation } from '../corpus/corpus.js';
import { normalize } from './offset.js';
import { extract, type Claim, type Issue } from './extract.js';

type Bucket = Claim['stance'] | 'unresolved';
interface CoverageRow {
  source: string;
  role: 'public' | 'internal';
  witnessTurns: number;
  totalClaims: number;
  unresolved: number;
  years: { lo: number; hi: number } | null;
  stance: Record<Bucket,number>;
}

interface AliasUsage {
  term: string;
  owners: string[];
  occurrences: number;
  unresolved: number;
}

export function coverage(corpus: Corpus) {
  const extracted=extract(corpus);
  const counts=new Map<string,CoverageRow>();
  for (const item of corpus.interviews) {
    counts.set(item.id,{
      source:item.id,role:item.access,witnessTurns:item.turns.filter(row=>row.role==='witness').length,
      totalClaims:0,unresolved:0,years:null,
      stance:{affirmed:0,negated:0,reported:0,uncertain:0,unresolved:0},
    });
  }
  const relations=new Map<Relation,{accepted:number;unresolved:number}>();
  const change=(relation: Relation,key: 'accepted'|'unresolved')=>{
    const row=relations.get(relation) ?? {accepted:0,unresolved:0};
    row[key]++;
    relations.set(relation,row);
  };
  const grouped=new Map<string,AliasUsage>();
  for (const entity of corpus.entities) {
    for (const term of [entity.label,...entity.aliases]) {
      const key=normalize(term);
      const value=grouped.get(key) ?? {term:key,owners:[],occurrences:0,unresolved:0};
      value.owners.push(entity.id);
      grouped.set(key,value);
    }
  }
  for (const claim of extracted.claims) {
    const row=counts.get(claim.source.interview)!;
    row.totalClaims++;
    row.stance[claim.stance]++;
    row.years=row.years===null ? {...claim.when} : {
      lo:Math.min(row.years.lo,claim.when.lo),hi:Math.max(row.years.hi,claim.when.hi),
    };
    change(claim.relation,'accepted');
    const phrase=claim.source.quote.slice(claim.subjectSpan.start-claim.source.start,claim.subjectSpan.end-claim.source.start);
    const usage=grouped.get(normalize(phrase));
    if (usage) {
      usage.occurrences++;
    }
  }
  const reasons=new Map<Issue['reason'],number>();
  for (const issue of extracted.issues) {
    const row=counts.get(issue.source.interview)!;
    row.unresolved++;
    row.stance.unresolved++;
    change(issue.relation,'unresolved');
    reasons.set(issue.reason,(reasons.get(issue.reason) ?? 0)+1);
    if (issue.reason==='subject_ambiguous') {
      const reading=normalize(issue.source.quote);
      for (const u of grouped.values()) {
        if (reading.includes(u.term) && u.owners.some(e=>issue.options.includes(e))) {
          u.unresolved++;
        }
      }
    }
  }
  return {
    archive:corpus.archive,sources:[...counts.values()],
    regions:[...relations.entries()].map(([relation,value])=>({relation,...value})),
    unresolved:[...reasons].map(([reason,total])=>({reason,total})),
    aliases:[...grouped.values()].filter(item=>item.occurrences>0 || item.unresolved>0 || item.owners.length>1),
  };
}
