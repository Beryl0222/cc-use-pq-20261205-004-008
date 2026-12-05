import { hash, id, InputError, keys, list, obj, one, text, unique } from '../corpus/validate.js';
import type { Event } from '../chronicle/events.js';
import { intersection, type Interval } from '../nlp/date.js';
import type { Claim } from '../nlp/extract.js';

export type Action = 'approve' | 'hold' | 'reject';
export interface Decision {
  event: string;
  version: string;
  action: Action;
  editor: string;
  note: string;
  selected: string[];
}
export interface ResolvedDecision {
  decision: Decision;
  evidence: Claim[];
  date: Interval | null;
}

function eventId(value: unknown): string {
  const raw = text(value,96,'事件编号');
  const [entity,relation,extra]=raw.split(':');
  if (extra !== undefined) {
    throw new InputError('event_id','事件编号格式无效');
  }
  return id(entity,'实体编号') + ':' + one(relation,['open','move','close','merge','rename'] as const,'事件类别');
}

function readDecision(value: unknown): Decision {
  const row=obj(value,'编辑决定');
  keys(row,['event','version','action','editor','note','selected'],'编辑决定');
  const selected=list(row.selected ?? [],0,200,'引文选择').map(v=>hash(v,'引文编号'));
  unique(selected,v=>v,'引文选择');
  return {
    event:eventId(row.event),
    version:hash(row.version,'事件版本'),
    action:one(row.action,['approve','hold','reject'] as const,'编辑决定'),
    editor:id(row.editor,'编辑代号'),
    note:text(row.note,1000,'编辑说明'),
    selected:selected.sort(),
  };
}

export function readDecisions(value: unknown): Decision[] {
  const rows=list(value,0,1000,'编辑决定').map(readDecision);
  unique(rows,r=>r.event,'事件决定');
  return rows;
}

export function resolveDecision(event: Event, decision: Decision): ResolvedDecision {
  if (event.id !== decision.event || event.version !== decision.version) {
    throw new InputError('stale','编辑决定对应的证词版本已经变化');
  }
  const byId=new Map(event.claims.map(claim=>[claim.id,claim]));
  const evidence=decision.selected.map(key=>{
    const value=byId.get(key);
    if (!value) {
      throw new InputError('claim','编辑选择了该事件之外的引文');
    }
    return value;
  });
  if (decision.action!=='approve') {
    if (evidence.length) {
      throw new InputError('decision','暂缓或驳回不选择签发引文');
    }
    return {decision,evidence,date:null};
  }
  if (!evidence.length || evidence.some(c=>c.stance!=='affirmed')) {
    throw new InputError('approval','批准须选择叙述者直接肯定的引文');
  }
  let date: Interval | null=evidence[0]!.when;
  for (const claim of evidence.slice(1)) {
    date=date && intersection(date,claim.when);
  }
  if (!date) {
    throw new InputError('approval','选中的证词之间没有一致年份');
  }
  return {decision,evidence,date};
}

export interface DecisionEntry {
  decision: Decision;
  state: 'valid' | 'stale' | 'orphaned' | 'invalid';
  reason: string | null;
}

export function inspectDecisions(events: Event[], decisions: Decision[]): DecisionEntry[] {
  const current=new Map(events.map(event=>[event.id,event]));
  return decisions.map(decision=>{
    const event=current.get(decision.event);
    if (!event) {
      return {decision,state:'orphaned',reason:'当前语料没有此事件'};
    }
    if (event.version!==decision.version) {
      return {decision,state:'stale',reason:'证词或门槛发生变化'};
    }
    try {
      resolveDecision(event,decision);
      return {decision,state:'valid',reason:null};
    } catch (error) {
      if (!(error instanceof InputError)) {
        throw error;
      }
      return {decision,state:'invalid',reason:error.message};
    }
  });
}
