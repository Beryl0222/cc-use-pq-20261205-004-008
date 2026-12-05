import type { Corpus, Relation } from '../corpus/corpus.js';
import { InputError, int, keys, obj, one } from '../corpus/validate.js';
import { events, type Event, type EvidenceStatus } from '../chronicle/events.js';
import { diagnoseOrdering } from '../chronicle/order.js';
import { extract, type Issue } from '../nlp/extract.js';
import { inspectDecisions, type Decision, type DecisionEntry } from './decision.js';

type Status=EvidenceStatus | 'extraction';
interface Filter {
  status: Status | null;
  from: number | null;
  to: number | null;
  offset: number;
  limit: number;
}

function filters(input: unknown): Filter {
  const row=obj(input,'待办过滤');
  keys(row,['status','from','to','offset','limit'],'待办过滤');
  return {
    status:row.status===undefined ? null : one(row.status,['corroborated','contradicted','provisional','unconfirmed','extraction'] as const,'状态'),
    from:row.from===undefined ? null : int(row.from,1900,2100,'开始年份'),
    to:row.to===undefined ? null : int(row.to,1900,2100,'结束年份'),
    offset:int(row.offset ?? 0,0,100000,'偏移'),
    limit:int(row.limit ?? 20,1,200,'数量'),
  };
}

interface Row {
  status: Status;
  relation: Relation;
  earliest: number | null;
  latest: number | null;
  event?: Event;
  issue?: Issue;
  decision?: DecisionEntry;
}
const tiers: Status[]=['contradicted','extraction','provisional','unconfirmed','corroborated'];

export function worklist(corpus: Corpus, choices: Decision[], input: unknown) {
  const filter=filters(input);
  if (filter.from!==null && filter.to!==null && filter.from>filter.to) {
    throw new InputError('range','开始年份晚于结束年份');
  }
  const extraction=extract(corpus);
  const discovered=events(corpus,extraction);
  const decisions=inspectDecisions(discovered,choices);
  const lookup=new Map(decisions.map(entry=>[entry.decision.event,entry]));
  const rows: Row[]=discovered.map(event=>{
    const decision=lookup.get(event.id);
    return {
      status:event.status,relation:event.relation,event,
      earliest:event.date?.lo ?? null,latest:event.date?.hi ?? null,
      ...(decision ? {decision} : {}),
    };
  });
  rows.push(...extraction.issues.map((issue): Row=>({
    status:'extraction',relation:issue.relation,earliest:null,latest:null,issue,
  })));
  const selected=rows.filter(row=>{
    if (filter.status!==null && filter.status!==row.status) {
      return false;
    }
    if (filter.from!==null && (row.latest===null || row.latest<filter.from)) {
      return false;
    }
    return filter.to===null || (row.earliest!==null && row.earliest<=filter.to);
  });
  selected.sort((a,b)=>tiers.indexOf(a.status)-tiers.indexOf(b.status)
    || (a.earliest ?? Infinity)-(b.earliest ?? Infinity)
    || a.relation.localeCompare(b.relation,'en'));
  const order=diagnoseOrdering(discovered.flatMap(e=>
    e.status==='corroborated' && e.date ? [{event:e.id,subject:e.subject,relation:e.relation,date:e.date}] : []));
  const count=Object.fromEntries(tiers.map(status=>[status,rows.filter(r=>r.status===status).length]));
  const next=filter.offset+filter.limit;
  return {count,decisions,order,matched:selected.length,next:next<selected.length ? next : null,items:selected.slice(filter.offset,next)};
}
