import { basename,join,resolve } from 'node:path';
import { lstatSync, readdirSync } from 'node:fs';
import { type Corpus } from '../corpus/corpus.js';
import { canonical, hash, id, InputError, int, keys, obj, sha } from '../corpus/validate.js';
import { events } from '../chronicle/events.js';
import { extract } from '../nlp/extract.js';
import { load, publish } from '../export/io.js';
import { inspectDecisions,readDecisions,resolveDecision,type Decision } from './decision.js';

interface Change {
  request: string;
  expected: string | null;
  operation: { action:'set'; choice:Decision } | { action:'withdraw'; event:string; editor:string };
}

export interface Receipt {
  schema: 1;
  edition: string;
  number: number;
  generation: string;
  parent: string | null;
  request: string;
  input: string;
  operation: Change['operation'];
}

interface State {
  edition: string;
  generation: string | null;
  decisions: Decision[];
  receipts: Receipt[];
}

function readOp(input: unknown): Change['operation'] {
  const operation=obj(input,'修订');
  if (operation.action==='set') {
    keys(operation,['action','choice'],'修订');
    return {action:'set',choice:readDecisions([operation.choice])[0]!};
  }
  if (operation.action==='withdraw') {
    keys(operation,['action','event','editor'],'撤回');
    const event=operation.event;
    if (typeof event!=='string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}:(open|move|close|rename|merge)$/u.test(event)) {
      throw new InputError('event_id','撤回须引用有效事件');
    }
    return {action:'withdraw',event,editor:id(operation.editor,'编辑代号')};
  }
  throw new InputError('operation','不支持的事务动作');
}

export function readChange(value: unknown): Change {
  const row=obj(value,'修订请求');
  keys(row,['request','expected','operation'],'修订请求');
  return {
    request:id(row.request,'请求编号'),
    expected:row.expected===null ? null : hash(row.expected,'前置版本'),
    operation:readOp(row.operation),
  };
}

function nextName(n: number): string {
  return 'r'+String(n).padStart(6,'0');
}

function readReceipt(input: unknown): Receipt {
  const row=obj(input,'修订记录');
  keys(row,['schema','edition','number','generation','parent','request','input','operation'],'修订记录');
  if (row.schema!==1) {
    throw new InputError('journal','不支持的修订记录版本');
  }
  const result: Receipt={
    schema:1,edition:id(row.edition,'编辑项目'),
    number:int(row.number,1,20000,'代次'),
    generation:hash(row.generation,'当前代次'),
    parent:row.parent===null ? null : hash(row.parent,'前代'),
    request:id(row.request,'请求编号'),
    input:hash(row.input,'语料版本'),
    operation:readOp(row.operation),
  };
  const {generation,...payload}=result;
  if (sha(payload)!==generation) {
    throw new InputError('journal','修订记录指纹不符');
  }
  return result;
}

function advance(entries: Map<string,Decision>, operation: Change['operation']): void {
  if (operation.action==='set') {
    entries.set(operation.choice.event,operation.choice);
  } else if (!entries.delete(operation.event)) {
    throw new InputError('withdraw','没有可撤回的编辑决定');
  }
}

export class Journal {
  readonly path: string;

  constructor(path: string,readonly corpus: Corpus) {
    this.path=resolve(path);
    if (!lstatSync(this.path).isDirectory()) {
      throw new InputError('journal','编辑工作区须为既有普通目录');
    }
  }

  load(): State {
    const collected=new Map<string,Decision>();
    const requests=new Set<string>();
    const receipts: Receipt[]=[];
    let parent: string | null=null;
    const dirs=readdirSync(this.path).filter(name=>/^r\d{6}$/u.test(name)).sort();
    if (dirs.length>20000) {
      throw new InputError('journal','编辑版本数量超限');
    }
    for (const [index,dir] of dirs.entries()) {
      const number=index+1;
      if (dir!==nextName(number)) {
        throw new InputError('journal','编辑历史中断在第 '+number+' 代');
      }
      const directory=join(this.path,dir);
      if (!lstatSync(directory).isDirectory()) {
        throw new InputError('journal','编辑历史含非普通目录');
      }
      const row=readReceipt(load(join(directory,'revision.json')));
      if (row.edition!==this.corpus.archive || row.number!==number || row.parent!==parent
          || requests.has(row.request)) {
        throw new InputError('journal','编辑历史链不连续或请求重复');
      }
      requests.add(row.request);
      advance(collected,row.operation);
      receipts.push(row);
      parent=row.generation;
    }
    return {
      edition:this.corpus.archive,generation:parent,
      decisions:[...collected.values()].sort((a,b)=>a.event.localeCompare(b.event,'en')),
      receipts,
    };
  }

  commit(request: Change): {receipt:Receipt; replay:boolean} {
    const state=this.load();
    const prior=state.receipts.find(row=>row.request===request.request);
    if (prior) {
      if (prior.parent!==request.expected || canonical(prior.operation)!==canonical(request.operation)) {
        throw new InputError('request','请求编号已经用于其他决定');
      }
      return {receipt:prior,replay:true};
    }
    if (request.expected!==state.generation) {
      throw new InputError('stale','编辑代次已变化');
    }
    const operation=request.operation;
    if (operation.action==='set') {
      const event=events(this.corpus,extract(this.corpus)).find(row=>row.id===operation.choice.event);
      if (!event) {
        throw new InputError('event_id','决定引用的事件不存在');
      }
      resolveDecision(event,operation.choice);
    } else if (!state.decisions.some(row=>row.event===operation.event)) {
      throw new InputError('withdraw','没有可撤回的决定');
    }
    const number=state.receipts.length+1;
    if (number>20000) {
      throw new InputError('journal','编辑历史已达到版本上限');
    }
    const body={
      schema:1 as const,edition:state.edition,number,parent:state.generation,
      request:request.request,input:sha(this.corpus),operation,
    };
    const receipt={...body,generation:sha(body)};
    try {
      publish(join(this.path,nextName(number)),new Map([['revision.json',canonical(receipt)+'\n']]));
    } catch (error) {
      if (!(error instanceof InputError) || !['busy','exists'].includes(error.code)) {
        throw error;
      }
      const winner=this.load().receipts.find(row=>row.request===request.request);
      if (winner?.generation===receipt.generation) {
        return {receipt:winner,replay:true};
      }
      throw new InputError('stale','其他提交已占用同一个修订位置，请重新读取');
    }
    return {receipt,replay:false};
  }

  status() {
    const state=this.load();
    const current=events(this.corpus,extract(this.corpus));
    return {
      folder:basename(this.path),edition:state.edition,generation:state.generation,
      history:state.receipts,
      decisions:inspectDecisions(current,state.decisions),
    };
  }
}
