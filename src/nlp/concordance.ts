import type { Corpus } from '../corpus/corpus.js';
import { id, InputError, int, keys, obj, one } from '../corpus/validate.js';
import { ExtractLexicon } from './lexicon.js';
import { clauses, OffsetText } from './offset.js';
import { findDates } from './date.js';

interface Occurrence {
  interview: string;
  turn: string;
  title: string;
  normalized: string;
  phrase: string;
  start: number;
  end: number;
  before: string;
  after: string;
  otherMatches: string[];
  years: {lo:number;hi:number}[];
  actionNear: string[];
}

export function concordance(corpus: Corpus,input: unknown) {
  const entry=obj(input,'词项索引');
  keys(entry,['subject','audience','length','offset','limit'],'词项索引');
  const subject=id(entry.subject,'实体');
  const audience=one(entry.audience ?? 'public',['public','internal'] as const,'读者范围');
  const length=int(entry.length ?? 18,1,100,'上下文宽度');
  const offset=int(entry.offset ?? 0,0,100000,'分页偏移');
  const limit=int(entry.limit ?? 25,1,200,'单页长度');
  const target=corpus.entities.find(e=>e.id===subject);
  if (!target) {
    throw new InputError('subject','资料不包含该实体');
  }
  const lexicon=new ExtractLexicon(corpus.entities);
  const rows: Occurrence[]=[];
  for (const interview of corpus.interviews) {
    if (audience==='public' && interview.access==='internal') {
      continue;
    }
    for (const turn of interview.turns) {
      if (turn.role!=='witness') {
        continue;
      }
      for (const clause of clauses(turn.text)) {
        const original=clause.text;
        const offsetText=new OffsetText(original);
        const matches=lexicon.mentions(offsetText);
        for (const match of matches) {
          if (!match.entities.some(entity=>entity.id===subject)) {
            continue;
          }
          const before=[...original.slice(0,match.start)].slice(-length).join('');
          const after=[...original.slice(match.end)].slice(0,length).join('');
          rows.push({
            interview:interview.id,turn:turn.id,title:target.label,
            normalized:new OffsetText(match.raw).normalized,phrase:match.raw,
            start:clause.start+match.start,end:clause.start+match.end,
            before,after,
            otherMatches:match.entities.filter(e=>e.id!==subject).map(e=>e.id).sort(),
            years:findDates(offsetText,interview.capturedYear).hits.map(item=>item.interval),
            actionNear:lexicon.actions(offsetText).filter(action=>action.start>=match.end && action.start-match.end<=30)
              .map(action=>action.value),
          });
        }
      }
    }
  }
  return {subject,audience,total:rows.length,from:offset,next:offset+limit<rows.length ? offset+limit : null,
    rows:rows.slice(offset,offset+limit)};
}
