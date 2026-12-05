import type { Corpus, Relation } from '../corpus/corpus.js';
import { id, InputError, keys, obj, one } from '../corpus/validate.js';
import type { Event } from './events.js';
import { events, publicEvent } from './events.js';
import { diagnoseOrdering, timeline } from './order.js';
import { extract, type Claim } from '../nlp/extract.js';
import { intersects, type Interval } from '../nlp/date.js';
import { independent } from './independence.js';

interface Candidate {
  range: Interval;
  proposedBy: string[];
  contradicts: string[];
  independentWitnesses: number;
}

function candidateRanges(item: Event): Candidate[] {
  const positive=item.claims.filter(claim=>claim.stance==='affirmed');
  const negative=item.claims.filter(claim=>claim.stance==='negated');
  const marks=new Set(positive.flatMap(claim=>[claim.when.lo,claim.when.hi+1]));
  const sorted=[...marks].sort((a,b)=>a-b);
  const values: Candidate[]=[];
  for (const [index,year] of sorted.entries()) {
    const next=sorted[index+1];
    if (next===undefined) {
      break;
    }
    const selected=positive.filter(claim=>claim.when.lo<=year && claim.when.hi>=year);
    if (!selected.length) {
      continue;
    }
    const range={lo:year,hi:next-1};
    values.push({
      range,proposedBy:selected.map(claim=>claim.id).sort(),
      contradicts:negative.filter(claim=>intersects(claim.when,range)).map(claim=>claim.id).sort(),
      independentWitnesses:independent(selected).size,
    });
  }
  return values;
}

function withQuotes(claims: Claim[]) {
  return claims.map(claim=>({
    id:claim.id,when:claim.when,stance:claim.stance,
    quote:claim.source.quote,interview:claim.source.interview,turn:claim.source.turn,
    span:{ start:claim.source.start,end:claim.source.end },
    marked:{subject:claim.subjectSpan,verb:claim.verbSpan,date:claim.dateSpan},
  }));
}

export function dossier(corpus: Corpus,input: unknown) {
  const request=obj(input,'实体专题');
  keys(request,['subject','audience','relation'],'实体专题');
  const subject=id(request.subject,'实体');
  const audience=one(request.audience ?? 'public',['internal','public'] as const,'可见范围');
  const relation: Relation | null=request.relation===undefined ? null
    : one(request.relation,['open','move','close','rename','merge'] as const,'事件类别');
  const entity=corpus.entities.find(row=>row.id===subject);
  if (!entity) {
    throw new InputError('subject','资料不包含该实体');
  }
  const data=extract(corpus);
  const matches=events(corpus,data)
    .filter(event=>event.subject===subject && (relation===null || event.relation===relation))
    .flatMap(event=>{
      const visible=audience==='public' ? publicEvent(event,corpus.minimumWitnesses) : event;
      return visible ? [visible] : [];
    });
  const suggested=matches.flatMap(event=>event.date && event.status==='corroborated'
    ? [{event:event.id,subject,relation:event.relation,date:event.date}] : []);
  const issues=data.issues.filter(issue=>issue.options.includes(subject)
    && (audience==='internal' || issue.source.access==='public')
    && (relation===null || issue.relation===relation));
  return {
    entity:{id:entity.id,label:entity.label,kind:entity.kind},audience,
    events:matches.map(event=>({
      event:event.id,relation:event.relation,status:event.status,
      candidates:candidateRanges(event),evidence:withQuotes(event.claims),
    })),
    timeline:timeline(suggested),ordering:diagnoseOrdering(suggested),
    unresolved:issues.map(row=>({reason:row.reason,relation:row.relation,
      quote:row.source.quote,interview:row.source.interview,turn:row.source.turn})),
  };
}
