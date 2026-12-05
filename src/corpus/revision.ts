import { readCorpus,type Corpus } from './corpus.js';
import { hash,id,InputError,int,keys,list,obj,one,sha,text } from './validate.js';

type Update =
  | { kind:'replace_text'; interview:string; turn:string; start:number; end:number; before:string; after:string }
  | { kind:'access'; interview:string; from:'public'|'internal'; to:'public'|'internal' }
  | { kind:'alias'; entity:string; from:string; to:string };

interface Request {
  base: string;
  updates: Update[];
}

function readUpdate(value: unknown): Update {
  const row=obj(value,'资料改动');
  switch (row.kind) {
    case 'replace_text': {
      keys(row,['kind','interview','turn','start','end','before','after'],'转录更正');
      const start=int(row.start,0,2999,'起点');
      return {
        kind:row.kind,interview:id(row.interview,'访谈'),turn:id(row.turn,'段落'),
        start,end:int(row.end,start+1,3000,'终点'),
        before:text(row.before,3000,'原句'),
        after:row.after==='' ? '' : text(row.after,3000,'更正内容'),
      };
    }
    case 'access':
      keys(row,['kind','interview','from','to'],'范围变更');
      return {
        kind:row.kind,interview:id(row.interview,'访谈'),
        from:one(row.from,['public','internal'] as const,'原范围'),
        to:one(row.to,['public','internal'] as const,'新范围'),
      };
    case 'alias':
      keys(row,['kind','entity','from','to'],'别名变更');
      return {
        kind:row.kind,entity:id(row.entity,'实体'),from:text(row.from,80,'原别名'),to:text(row.to,80,'新别名'),
      };
    default:
      throw new InputError('update','不支持的资料变更类型');
  }
}

function readRequest(value: unknown): Request {
  const row=obj(value,'资料修订');
  keys(row,['base','updates'],'资料修订');
  return {
    base:hash(row.base,'资料基线'),
    updates:list(row.updates,1,300,'资料改动').map(readUpdate),
  };
}

function boundary(value: string,index: number): boolean {
  if (index===0 || index===value.length) {
    return true;
  }
  return Array.from(new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(value))
    .some(item=>item.index===index);
}

function revisions(rows: Extract<Update,{kind:'replace_text'}>[], old: string): string {
  const ordered=[...rows].sort((a,b)=>a.start-b.start);
  const parts: string[]=[];
  let pointer=0;
  for (const row of ordered) {
    if (row.start<pointer || !boundary(old,row.start) || !boundary(old,row.end)) {
      throw new InputError('patch_range','更正范围重叠或切断一个字素');
    }
    if (old.slice(row.start,row.end)!==row.before || row.before===row.after) {
      throw new InputError('patch_stale','更正的原句已变化或没有改动');
    }
    parts.push(old.slice(pointer,row.start),row.after);
    pointer=row.end;
  }
  parts.push(old.slice(pointer));
  return parts.join('');
}

export function corpusInput(value: Corpus) {
  return {
    schema:value.schema,archive:value.archive,entities:value.entities,
    interviews:value.interviews,minimumWitnesses:value.minimumWitnesses,
  };
}

export function revise(corpus: Corpus,input: unknown) {
  const request=readRequest(input);
  if (request.base!==sha(corpus)) {
    throw new InputError('patch_stale','资料指纹与修订基线不一致');
  }
  const result=structuredClone(corpus);
  const documents=new Map(result.interviews.map(row=>[row.id,row]));
  const entities=new Map(result.entities.map(row=>[row.id,row]));
  const textUpdates=new Map<string,Extract<Update,{kind:'replace_text'}>[]>();
  const otherKeys=new Set<string>();
  for (const row of request.updates) {
    if (row.kind==='replace_text') {
      const key=row.interview+':'+row.turn;
      const entries=textUpdates.get(key) ?? [];
      entries.push(row);
      textUpdates.set(key,entries);
      continue;
    }
    const key=row.kind==='access' ? 's:'+row.interview : 'a:'+row.entity+':'+row.from;
    if (otherKeys.has(key)) {
      throw new InputError('duplicate','请求重复改动同一条目');
    }
    otherKeys.add(key);
    if (row.kind==='access') {
      const item=documents.get(row.interview);
      if (!item || item.access!==row.from || row.from===row.to) {
        throw new InputError('patch_stale','原访谈范围已变化');
      }
      item.access=row.to;
    } else {
      const item=entities.get(row.entity);
      const index=item?.aliases.indexOf(row.from) ?? -1;
      if (!item || index<0 || row.from===row.to) {
        throw new InputError('patch_stale','原实体别名已变化');
      }
      item.aliases[index]=row.to;
    }
  }
  for (const entries of textUpdates.values()) {
    const first=entries[0]!;
    const turn=documents.get(first.interview)?.turns.find(row=>row.id===first.turn);
    if (!turn) {
      throw new InputError('patch_stale','更正段落已不存在');
    }
    turn.text=revisions(entries,turn.text);
  }
  const checked=readCorpus(corpusInput(result));
  return {before:request.base,after:sha(checked),corpus:checked,changed:request.updates.length};
}
