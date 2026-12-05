import type { Corpus, Relation } from '../corpus/corpus.js';
import { id, InputError, keys, list, obj, one, unique } from '../corpus/validate.js';
import { buildEvent, publicEvent, type Event } from '../chronicle/events.js';
import { diagnoseOrdering, timeline } from '../chronicle/order.js';
import type { Interval } from '../nlp/date.js';
import type { Claim } from '../nlp/extract.js';
import { resolveDecision, type Decision } from './decision.js';

export interface Request {
  kind: 'complete' | 'eligible';
  audience: 'public' | 'internal';
  subjects: string[];
}

export interface EditionItem {
  event: string;
  title: string;
  subject: string;
  relation: Relation;
  date: Interval;
  evidence: Evidence[];
  method: 'corroborated' | 'editor';
}

export interface Evidence {
  interview: string;
  turn: string;
  start: number;
  end: number;
  quote: string;
}

export interface Omission {
  event: string;
  code: 'stale' | 'contradicted' | 'not_enough' | 'editor_hold' | 'editor_reject' | 'restricted_evidence' | 'reversed';
}

export interface Edition {
  schema: 1;
  archive: string;
  audience: Request['audience'];
  items: EditionItem[];
  omitted: Omission[];
  bands: ReturnType<typeof timeline>;
  ordering: ReturnType<typeof diagnoseOrdering>;
}

export function readRequest(value: unknown, corpus: Corpus): Request {
  const row=obj(value,'编发请求');
  keys(row,['kind','audience','subjects'],'编发请求');
  const subjects=list(row.subjects ?? [],0,150,'选定实体').map(v=>id(v,'实体'));
  unique(subjects,v=>v,'实体选择');
  for (const subject of subjects) {
    if (!corpus.entities.some(e=>e.id===subject)) {
      throw new InputError('subject','编发实体不存在 ' + subject);
    }
  }
  return {
    kind:one(row.kind,['complete','eligible'] as const,'编发方式'),
    audience:one(row.audience,['public','internal'] as const,'读者范围'),
    subjects,
  };
}

function note(claim: Claim): Evidence {
  const { interview,turn,quote,start,end }=claim.source;
  return {interview,turn,quote,start,end};
}

function visible(item: Event, request: Request, minimum: number): Event | null {
  return request.audience==='public' ? publicEvent(item,minimum) : item;
}

type Evaluation = { claims: Claim[]; date: Interval; method: EditionItem['method'] } | Omission['code'];

function decide(event: Event, permitted: Event, decision: Decision | undefined, threshold: number): Evaluation {
  if (decision) {
    if (decision.version!==event.version) {
      return 'stale';
    }
    if (decision.action==='hold') {
      return 'editor_hold';
    }
    if (decision.action==='reject') {
      return 'editor_reject';
    }
    const selected=resolveDecision(event,decision);
    const allowed=new Set(permitted.claims.map(c=>c.id));
    if (selected.evidence.some(c=>!allowed.has(c.id))) {
      return 'restricted_evidence';
    }
    return { claims:selected.evidence,date:selected.date!,method:'editor' };
  }
  if (permitted.status==='contradicted') {
    return 'contradicted';
  }
  if (permitted.status!=='corroborated') {
    return 'not_enough';
  }
  const claims=permitted.claims.filter(c=>c.stance==='affirmed');
  const evaluated=buildEvent(event.id,claims,threshold);
  return {claims,date:evaluated.date!,method:'corroborated'};
}

export function buildEdition(corpus: Corpus, events: Event[], decisions: Decision[], request: Request, allowEmpty = false): Edition {
  const byEvent = new Map(decisions.map(d=>[d.event,d]));
  const wanted = new Set(request.subjects);
  const labels = new Map(corpus.entities.map(e=>[e.id,e.label]));
  const items: EditionItem[]=[];
  const omitted: Omission[]=[];
  for (const event of events) {
    if (wanted.size && !wanted.has(event.subject)) {
      continue;
    }
    const permitted = visible(event,request,corpus.minimumWitnesses);
    if (!permitted) {
      continue;
    }
    const result=decide(event,permitted,byEvent.get(event.id),corpus.minimumWitnesses);
    if (typeof result==='string') {
      omitted.push({event:event.id,code:result});
      continue;
    }
    items.push({
      event:event.id,title:labels.get(event.subject)!,subject:event.subject,relation:event.relation,
      date:result.date,method:result.method,evidence:result.claims.map(note),
    });
  }
  const conflicts=diagnoseOrdering(items);
  const unsafe=new Set(conflicts.filter(c=>c.reason==='definitely_reversed').flatMap(c=>[c.first,c.second]));
  for (const event of unsafe) {
    omitted.push({event,code:'reversed'});
  }
  if (request.kind==='complete' && omitted.length) {
    throw new InputError('edition_blocked','还有 ' + omitted.length + ' 个公开范围内的事件待核对');
  }
  const included=items.filter(item=>!unsafe.has(item.event));
  if (!included.length && !allowEmpty) {
    throw new InputError('edition_empty','所选范围没有可编发的事件');
  }
  const bands=timeline(included.map(({event,subject,relation,date})=>({event,subject,relation,date})));
  return {schema:1,archive:corpus.archive,audience:request.audience,items:included,omitted,bands,ordering:conflicts};
}
