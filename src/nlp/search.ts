import type { Corpus } from '../corpus/corpus.js';
import { InputError, int, keys, obj, one, text } from '../corpus/validate.js';
import { ExtractLexicon } from './lexicon.js';
import { clauses, OffsetText, type Clause } from './offset.js';
import { findDates } from './date.js';

interface Request {
  query: string;
  audience: 'public' | 'internal';
  from: number | null;
  to: number | null;
  offset: number;
  limit: number;
}

interface Chunk {
  interview: string;
  turn: string;
  read: Clause;
  captured: number;
  tokens: string[];
}

function readRequest(input: unknown): Request {
  const row=obj(input,'检索');
  keys(row,['query','audience','from','to','offset','limit'],'检索');
  const from=row.from === undefined ? null : int(row.from,1900,2100,'最早年份');
  const to=row.to === undefined ? null : int(row.to,from ?? 1900,2100,'最晚年份');
  return {
    query:text(row.query,120,'关键词'),
    audience:one(row.audience ?? 'public',['public','internal'] as const,'读者范围'),
    from,to,offset:int(row.offset ?? 0,0,100000,'偏移量'),limit:int(row.limit ?? 20,1,100,'条数'),
  };
}

function documents(corpus: Corpus, request: Request): Chunk[] {
  const chunks: Chunk[]=[];
  for (const interview of corpus.interviews) {
    if (request.audience==='public' && interview.access!=='public') {
      continue;
    }
    for (const turn of interview.turns) {
      if (turn.role!=='witness') {
        continue;
      }
      for (const read of clauses(turn.text)) {
        const offset=new OffsetText(read.text);
        if (request.from!==null || request.to!==null) {
          const matches=findDates(offset,interview.capturedYear).hits;
          if (!matches.some(({interval})=>interval.lo <= (request.to ?? 2100) && interval.hi >= (request.from ?? 1900))) {
            continue;
          }
        }
        chunks.push({interview:interview.id,turn:turn.id,read,captured:interview.capturedYear,tokens:offset.tokens()});
      }
    }
  }
  return chunks;
}

function count(values: readonly string[]): Map<string,number> {
  const result=new Map<string,number>();
  for (const term of values) {
    result.set(term,(result.get(term) ?? 0)+1);
  }
  return result;
}

interface SearchHit {
  interview: string;
  turn: string;
  start: number;
  end: number;
  quote: string;
  score: number;
  entities: string[];
  keywords: string[];
}

export function search(corpus: Corpus, input: unknown) {
  const request=readRequest(input);
  const lexicon=new ExtractLexicon(corpus.entities);
  const query=new OffsetText(request.query);
  const terms=[...new Set(query.tokens())];
  if (!terms.length) {
    throw new InputError('query','检索词不包含可匹配的文字');
  }
  const requested=lexicon.mentions(query);
  const certain=new Set(requested.flatMap(item=>item.entities.length===1 ? [item.entities[0]!.id] : []));
  const chunks=documents(corpus,request);
  const documentsWithTerm=new Map<string,number>();
  const indexed=chunks.map(chunk=>{
    const counts=count(chunk.tokens);
    for (const term of terms) {
      if (counts.has(term)) {
        documentsWithTerm.set(term,(documentsWithTerm.get(term) ?? 0)+1);
      }
    }
    return {chunk,counts};
  });
  const average=Math.max(1,chunks.reduce((n,chunk)=>n+chunk.tokens.length,0)/Math.max(1,chunks.length));
  const results: SearchHit[]=[];
  for (const {chunk,counts} of indexed) {
    let score=0;
    const keywords: string[]=[];
    for (const term of terms) {
      const times=counts.get(term) ?? 0;
      if (times===0) {
        continue;
      }
      const df=documentsWithTerm.get(term)!;
      const weight=Math.log(1+(chunks.length-df+0.5)/(df+0.5));
      const length=0.4+0.6*chunk.tokens.length/average;
      score+=weight*times*2.2/(times+1.2*length);
      keywords.push(term);
    }
    const offset=new OffsetText(chunk.read.text);
    const entities=[...new Set(lexicon.mentions(offset)
      .filter(item=>item.entities.length===1).map(item=>item.entities[0]!.id))].sort();
    score+=entities.filter(entity=>certain.has(entity)).length*2;
    if (offset.normalized.includes(query.normalized)) {
      score+=1;
    }
    if (score>0) {
      results.push({
        interview:chunk.interview,turn:chunk.turn,start:chunk.read.start,end:chunk.read.end,
        quote:chunk.read.text,score,entities,keywords,
      });
    }
  }
  results.sort((a,b)=>b.score-a.score || a.interview.localeCompare(b.interview,'en')
    || a.turn.localeCompare(b.turn,'en') || a.start-b.start);
  const next=request.offset+request.limit;
  return {total:results.length,next:next<results.length ? next : null,items:results.slice(request.offset,next)};
}
