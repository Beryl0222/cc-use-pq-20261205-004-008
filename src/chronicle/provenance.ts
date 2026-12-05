import type { Corpus } from '../corpus/corpus.js';
import { id, InputError, keys, obj, one } from '../corpus/validate.js';
import { independent } from './independence.js';
import { events, publicEvent, type Event } from './events.js';
import { extract, type Claim } from '../nlp/extract.js';
import { OffsetText } from '../nlp/offset.js';
import { intersects } from '../nlp/date.js';

interface Link {
  first: string;
  second: string;
  shared: 'participant' | 'record' | 'participant_and_record' | null;
  languageSimilarity: number;
  datesOverlap: boolean;
  conflicting: boolean;
}

function fingerprint(text: string): Set<string> {
  const tokens=new OffsetText(text).tokens().slice(0,100);
  const markers=new Set<string>();
  if (tokens.length<3) {
    markers.add(tokens.join(' '));
  } else {
    for (let i=0;i<tokens.length-2;i++) {
      markers.add(tokens.slice(i,i+3).join(' '));
    }
  }
  return markers;
}

function similarity(a: Set<string>, b: Set<string>): number {
  let same=0;
  for (const term of a) {
    if (b.has(term)) {
      same++;
    }
  }
  const count=a.size+b.size-same;
  return count ? Math.round(1000*same/count)/1000 : 0;
}

function label(a: Claim,b: Claim): Link['shared'] {
  const contributor=a.source.contributor===b.source.contributor;
  const record=a.source.recordGroup===b.source.recordGroup;
  if (contributor && record) {
    return 'participant_and_record';
  }
  return contributor ? 'participant' : record ? 'record' : null;
}

function opposition(a: Claim,b: Claim): boolean {
  const sameTime=intersects(a.when,b.when);
  if (a.stance==='affirmed' && b.stance==='affirmed') {
    return !sameTime;
  }
  return sameTime && ((a.stance==='affirmed' && b.stance==='negated')
    || (b.stance==='affirmed' && a.stance==='negated'));
}

function relationships(event: Event): {items:Link[]; truncated:boolean; examined:number} {
  const rows=event.claims.slice(0,128);
  const patterns=rows.map(claim=>fingerprint(claim.source.quote));
  const links: Link[]=[];
  for (const [i,a] of rows.entries()) {
    for (let j=i+1;j<rows.length;j++) {
      const b=rows[j]!;
      const shared=label(a,b);
      const languageSimilarity=similarity(patterns[i]!,patterns[j]!);
      const conflicting=opposition(a,b);
      if (shared!==null || conflicting || languageSimilarity>=0.55) {
        links.push({
          first:a.id,second:b.id,shared,languageSimilarity,
          datesOverlap:intersects(a.when,b.when),conflicting,
        });
      }
    }
  }
  links.sort((a,b)=>Number(b.conflicting)-Number(a.conflicting)
    || Number(b.shared!==null)-Number(a.shared!==null) || b.languageSimilarity-a.languageSimilarity
    || a.first.localeCompare(b.first,'en') || a.second.localeCompare(b.second,'en'));
  return {items:links.slice(0,500),truncated:rows.length!==event.claims.length || links.length>500,examined:rows.length};
}

export function provenance(corpus: Corpus,input: unknown) {
  const row=obj(input,'来源核对');
  keys(row,['subject','relation','audience'],'来源核对');
  const subject=id(row.subject,'实体');
  const relation=one(row.relation,['open','move','close','rename','merge'] as const,'事件类别');
  const audience=one(row.audience ?? 'internal',['public','internal'] as const,'读者范围');
  const event=events(corpus,extract(corpus)).find(row=>row.subject===subject && row.relation===relation);
  const visible=event && (audience==='public' ? publicEvent(event,corpus.minimumWitnesses) : event);
  if (!visible) {
    throw new InputError('event','指定范围没有可用事件');
  }
  const affirmative=visible.claims.filter(claim=>claim.stance==='affirmed');
  const dep=independent(affirmative);
  return {
    audience,event:visible.id,status:visible.status,independence:dep,
    links:relationships(visible),
    evidence:visible.claims.map(claim=>({
      id:claim.id,quote:claim.source.quote,stance:claim.stance,when:claim.when,
      interview:claim.source.interview,turn:claim.source.turn,
      ...(audience==='internal' ? {original:claim.source.recordGroup,contributor:claim.source.contributor} : {}),
    })),
  };
}
