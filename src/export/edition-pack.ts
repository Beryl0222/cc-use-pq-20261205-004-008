import { join, resolve } from 'node:path';
import { timeline } from '../chronicle/order.js';
import type { Corpus } from '../corpus/corpus.js';
import { canonical,digest,hash,id,InputError,int,keys,list,obj,one,text,unique } from '../corpus/validate.js';
import type { Edition, EditionItem, Evidence } from '../desk/edition.js';
import { exactFiles,parse,publish,readText } from './io.js';

const payloadNames=['edition.json','citations.json','timeline.md'] as const;
type Filename=typeof payloadNames[number];
const files=[...payloadNames,'manifest.json'];
const captions={open:'开办',move:'搬迁',close:'关闭',rename:'更名',merge:'合并'};

interface CitationTurn {
  interview: string;
  turn: string;
  length: number;
  snippets: { start: number; end: number; quote: string }[];
}

interface Metadata {
  bytes: number;
  sha256: string;
}

interface Manifest {
  schema: 1;
  archive: string;
  audience: Edition['audience'];
  files: Record<Filename,Metadata>;
}

function checkedTurn(corpus: Corpus,evidence: Evidence,audience: Edition['audience']) {
  const interview=corpus.interviews.find(item=>item.id===evidence.interview);
  const turn=interview?.turns.find(item=>item.id===evidence.turn);
  if (!turn || turn.role!=='witness' || (audience==='public' && interview!.access!=='public')
      || turn.text.slice(evidence.start,evidence.end)!==evidence.quote) {
    throw new InputError('citation','引文与已授权的原段不一致');
  }
  return turn;
}

function citations(corpus: Corpus,edition: Edition): CitationTurn[] {
  const gathered=new Map<string,CitationTurn>();
  for (const item of edition.items) {
    for (const evidence of item.evidence) {
      const turn=checkedTurn(corpus,evidence,edition.audience);
      const key=evidence.interview+':'+evidence.turn;
      const existing=gathered.get(key) ?? {
        interview:evidence.interview,turn:evidence.turn,length:turn.text.length,snippets:[],
      };
      if (!existing.snippets.some(s=>s.start===evidence.start && s.end===evidence.end)) {
        existing.snippets.push({start:evidence.start,end:evidence.end,quote:evidence.quote});
      }
      gathered.set(key,existing);
    }
  }
  return [...gathered.values()].sort((a,b)=>a.interview.localeCompare(b.interview,'en') || a.turn.localeCompare(b.turn,'en'))
    .map(item=>({...item,snippets:item.snippets.sort((a,b)=>a.start-b.start || a.end-b.end)}));
}

function escaped(value: string): string {
  return value.replace(/[\\<>#*_~|`\[\]]/gu,'\\$&');
}

function render(edition: Edition): string {
  const title='# 口述史时间线';
  const byId=new Map(edition.items.map(row=>[row.event,row]));
  const sections=[title,''];
  for (const band of edition.bands) {
    sections.push('## '+band.from+(band.from===band.to ? '' : ' 至 '+band.to)+' 年','');
    for (const info of band.events) {
      const item=byId.get(info.event)!;
      sections.push('- '+escaped(item.title)+' · '+captions[item.relation]);
      for (const evidence of item.evidence) {
        sections.push('  - '+escaped(evidence.quote)+'（'+evidence.interview+'/'+evidence.turn+'）');
      }
    }
    sections.push('');
  }
  return sections.join('\n')+'\n';
}

function metadata(body: string): Metadata {
  return {bytes:Buffer.byteLength(body),sha256:digest(body)};
}

function encoded<T>(body: T): string {
  return canonical(body)+'\n';
}

export function issue(corpus: Corpus,edition: Edition,destination: string) {
  const items=citations(corpus,edition);
  const output={
    'edition.json':encoded(edition),
    'citations.json':encoded(items),
    'timeline.md':render(edition),
  };
  const manifest: Manifest={
    schema:1,archive:edition.archive,audience:edition.audience,
    files:Object.fromEntries(payloadNames.map(k=>[k,metadata(output[k])])) as Manifest['files'],
  };
  const manifestText=encoded(manifest);
  const folder=publish(destination,new Map([...payloadNames.map(k=>[k,output[k]] as const),['manifest.json',manifestText]]));
  return {folder,manifestSha:digest(manifestText),events:edition.items.length,omitted:edition.omitted.length};
}

function readManifest(body: string): Manifest {
  const row=obj(parse(body),'清单');
  keys(row,['schema','archive','audience','files'],'清单');
  if (row.schema!==1) {
    throw new InputError('schema','清单版本不支持');
  }
  const inventory=obj(row.files,'文件');
  keys(inventory,payloadNames,'文件');
  const values=payloadNames.map(name=>{
    const file=obj(inventory[name],name);
    keys(file,['bytes','sha256'],name);
    return [name,{bytes:int(file.bytes,1,32*1024*1024,'文件长度'),sha256:hash(file.sha256,name)}] as const;
  });
  const output: Manifest={
    schema:1,archive:id(row.archive,'项目名'),
    audience:one(row.audience,['public','internal'] as const,'读者'),
    files:Object.fromEntries(values) as Manifest['files'],
  };
  if (encoded(output)!==body) {
    throw new InputError('manifest','清单不是规范编码');
  }
  return output;
}

function readCitations(input: unknown): Map<string,Map<string,string>> {
  const range=new Map<string,Map<string,string>>();
  for (const value of list(input,0,6400,'引文表')) {
    const row=obj(value,'引文表条目');
    const key=id(row.interview,'访谈')+':'+id(row.turn,'段落');
    if (range.has(key)) {
      throw new InputError('citation','引文表重复登记段落');
    }
    const length=int(row.length,1,3000,'段落长度');
    const excerpts=new Map<string,string>();
    for (const value of list(row.snippets,1,3000,'引文')) {
      const snippet=obj(value,'引文');
      const start=int(snippet.start,0,length-1,'引文起点');
      const end=int(snippet.end,start+1,length,'引文终点');
      const quote=text(snippet.quote,3000,'引文文本');
      const code=start+':'+end;
      if (quote.length!==end-start || excerpts.has(code)) {
        throw new InputError('citation','引文位置无效或重复');
      }
      excerpts.set(code,quote);
    }
    range.set(key,excerpts);
  }
  return range;
}

function checkItems(edition: Record<string,unknown>, sources: Map<string,Map<string,string>>): EditionItem[] {
  const result=list(edition.items,0,750,'编发条目').map(value=>{
    const row=obj(value,'编发条目');
    const subject=id(row.subject,'编发实体');
    const relation=one(row.relation,['open','move','close','rename','merge'] as const,'事件类别');
    if (row.event!==subject+':'+relation) {
      throw new InputError('event','编发事件与类别不一致');
    }
    const date=obj(row.date,'年份');
    const lo=int(date.lo,1900,2100,'起年');
    const hi=int(date.hi,lo,2100,'迄年');
    const evidence=list(row.evidence,1,150000,'编发依据').map(value=>{
      const quote=obj(value,'引文');
      const interview=id(quote.interview,'访谈');
      const turn=id(quote.turn,'段落');
      const body=text(quote.quote,3000,'引文文本');
      const start=int(quote.start,0,2999,'引文起点');
      const end=int(quote.end,start+1,3000,'引文终点');
      if (sources.get(interview+':'+turn)?.get(start+':'+end)!==body) {
        throw new InputError('citation','编发引文与引文清单不符');
      }
      return {interview,turn,quote:body,start,end};
    });
    return {
      event:row.event,subject,relation,date:{lo,hi},evidence,title:text(row.title,80,'编发标题'),
      method:one(row.method,['corroborated','editor'] as const,'编发依据类型'),
    };
  });
  unique(result,row=>row.event,'编发事件');
  return result;
}

export function verify(folder: string, expected?: string) {
  const path=resolve(folder);
  exactFiles(path,files);
  const body=readText(join(path,'manifest.json'),4096);
  const manifestSha=digest(body);
  if (expected!==undefined && hash(expected,'预期摘要')!==manifestSha) {
    throw new InputError('manifest_hash','清单与独立摘要不符');
  }
  const manifest=readManifest(body);
  const contents=Object.fromEntries(payloadNames.map(name=>{
    const expected=manifest.files[name];
    const data=readText(join(path,name),expected.bytes);
    const actual=metadata(data);
    if (actual.bytes!==expected.bytes || actual.sha256!==expected.sha256) {
      throw new InputError('payload_hash','交付文件不匹配 '+name);
    }
    return [name,data];
  })) as Record<Filename,string>;
  const stored=obj(parse(contents['edition.json']),'编发结果');
  if (stored.schema!==1 || stored.archive!==manifest.archive || stored.audience!==manifest.audience) {
    throw new InputError('edition','编发结果与清单不一致');
  }
  const sources=readCitations(parse(contents['citations.json']));
  const items=checkItems(stored,sources);
  const bands = timeline(items.map(({event,subject,relation,date}) => ({event,subject,relation,date})));
  if (canonical(bands) !== canonical(stored.bands)) {
    throw new InputError('timeline', '连续年份区间与编发条目不一致');
  }
  const references = new Set(items.flatMap(item => item.evidence.map(quote =>
    quote.interview + ':' + quote.turn + ':' + quote.start + ':' + quote.end)));
  for (const [turn, citations] of sources) {
    for (const span of citations.keys()) {
      if (!references.has(turn + ':' + span)) {
        throw new InputError('citation','引文清单包含未使用的内容');
      }
    }
  }
  const proposed=render({...stored,items,bands} as unknown as Edition);
  if (proposed!==contents['timeline.md']) {
    throw new InputError('timeline','阅读版与结构化事件不一致');
  }
  return {manifestSha,archive:manifest.archive,audience:manifest.audience,events:items.length};
}
