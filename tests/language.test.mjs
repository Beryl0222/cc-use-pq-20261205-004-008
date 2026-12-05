import assert from 'node:assert/strict';
import test from 'node:test';
import { readCorpus } from '../dist/corpus/corpus.js';
import { sha } from '../dist/corpus/validate.js';
import { revise } from '../dist/corpus/revision.js';
import { intersects,intersection,findDates } from '../dist/nlp/date.js';
import { clauses,OffsetText } from '../dist/nlp/offset.js';
import { ExtractLexicon } from '../dist/nlp/lexicon.js';
import { extract,stance } from '../dist/nlp/extract.js';
import { search } from '../dist/nlp/search.js';
import { concordance } from '../dist/nlp/concordance.js';
import { coverage } from '../dist/nlp/coverage.js';
import { corpus,dataset,raw } from './support.mjs';

test('input rejects a duplicate and invalid dates for recorded documents',()=>{
  const input=raw();
  input.interviews.push(structuredClone(input.interviews[0]));
  assert.throws(()=>readCorpus(input),{code:'duplicate'});
  input.interviews.pop();
  input.interviews[0].capturedYear=2101;
  assert.throws(()=>readCorpus(input),{code:'number'});
  input.interviews[0].capturedYear=2025;
  input.interviews[0].turns[0].role='editor';
  assert.throws(()=>readCorpus(input),{code:'enum'});
  input.interviews[0].turns[0].role='witness';
  input.interviews[0].turns[0].text='a\u0000b';
  assert.throws(()=>readCorpus(input),{code:'text'});
});

test('normalization preserves exact offsets of surrogate emoji, composing marks and ligatures',()=>{
  const input='🧰 ＣＷ e\u0301 ﬂ';
  const state=new OffsetText(input);
  assert.equal(state.normalized,'🧰 cw é fl');
  for (const [needle,source] of [['cw','ＣＷ'],['é','e\u0301'],['f','ﬂ']]) {
    const at=state.normalized.indexOf(needle);
    const span=state.span(at,at+needle.length);
    assert.equal(input.slice(span.start,span.end),source);
  }
  assert.throws(()=>state.span(2,1),RangeError);
});

test('clauses split editorial punctuation and keep UTF-16 offsets',()=>{
  const original='  🧰 甲厂投产。  乙厂搬迁；待核  ';
  const result=clauses(original);
  assert.deepEqual(result.map(x=>x.text),['🧰 甲厂投产','乙厂搬迁','待核']);
  assert.ok(result.every(item=>original.slice(item.start,item.end)===item.text));
  assert.equal(result[0].start,2);
  assert.deepEqual(clauses('； ！？'),[]);
});

test('entity matching keeps the longest alias and exposes genuine homonyms',()=>{
  const lexicon=new ExtractLexicon(corpus().entities);
  const text=new OffsetText('初看澄湾机修厂和望桥，随后在 ＣＷ 复核');
  const hits=lexicon.mentions(text);
  assert.deepEqual(hits.map(item=>item.raw),['澄湾机修厂','望桥','ＣＷ']);
  assert.deepEqual(hits[1].entities.map(entity=>entity.id),['school','park']);
  assert.equal(lexicon.mentions(new OffsetText('ACW123')).length,0);
  assert.deepEqual(lexicon.actions(new OffsetText('正式开办并投产')).map(a=>a.raw),['正式开办','投产']);
});

test('dates parse intervals, approximate years and Chinese/full-width digits',()=>{
  const text=new OffsetText('约一九八二年；１９８８年至1990年；1998年前后；2026年');
  const data=findDates(text,2025);
  assert.deepEqual(data.hits.map(x=>x.interval),[
    {lo:1981,hi:1983},{lo:1988,hi:1990},{lo:1997,hi:1999},
  ]);
  assert.equal(text.original.slice(data.invalid[0].start,data.invalid[0].end),'2026年');
  assert.equal(intersects({lo:1980,hi:1982},{lo:1982,hi:1984}),true);
  assert.deepEqual(intersection({lo:1980,hi:1982},{lo:1982,hi:1984}),{lo:1982,hi:1982});
  assert.equal(intersection({lo:1980,hi:1981},{lo:1982,hi:1984}),null);
});

test('range rejection consumes both endpoints and will not reinterpret them separately',()=>{
  const text=new OffsetText('1999年到1980年，1991年');
  const value=findDates(text,2024);
  assert.deepEqual(value.hits.map(x=>x.interval),[{lo:1991,hi:1991}]);
  assert.equal(value.invalid.length,1);
  assert.equal(text.original.slice(value.invalid[0].start,value.invalid[0].end),'1999年到1980年');
});

test('stance keeps negation, indirect speech and uncertainty distinct',()=>{
  assert.equal(stance('机械厂1988年并未',''),'negated');
  assert.equal(stance('听说厂区1990年',''),'reported');
  assert.equal(stance('听说厂区1990年并未',''),'reported');
  assert.equal(stance('可能那座厂1989年没有',''),'uncertain');
  assert.equal(stance('厂区可能1990年',''),'uncertain');
  assert.equal(stance('厂区1990年','我记不清'),'uncertain');
  assert.equal(stance('厂区1990年',''),'affirmed');
});

test('extraction excludes interview questions and preserves entity, verb and date marks',()=>{
  const {input,evidence}=dataset();
  const record=evidence.claims.find(c=>c.source.interview==='w-a' && c.relation==='open');
  assert.equal(record.when.lo,1982);
  assert.equal(record.subject,'works');
  const original=input.interviews[0].turns[1].text;
  assert.equal(original.slice(record.subjectSpan.start,record.subjectSpan.end),'澄湾机修厂');
  assert.equal(original.slice(record.dateSpan.start,record.dateSpan.end),'１９８２年');
  assert.equal(original.slice(record.verbSpan.start,record.verbSpan.end),'投产');
  assert.equal(original.slice(record.source.start,record.source.end),record.source.quote);
  assert.equal(evidence.claims.some(row=>row.source.turn==='ask'),false);
  assert.equal(evidence.claims.filter(c=>c.stance==='negated').length,1);
  assert.equal(evidence.claims.filter(c=>c.stance==='reported').length,1);
});

test('unknown subjects, homonyms, ambiguous years and future years stay in separate issue classes',()=>{
  const input=corpus(r=>{
    r.interviews[0].turns.push({id:'extra',role:'witness',
      text:'1989年关闭。望桥1991年启用。机修厂1990年与1991年投产。机修厂2050年停产。'});
  });
  const out=extract(input);
  const here=out.issues.filter(row=>row.source.turn==='extra');
  assert.deepEqual(here.map(row=>row.reason),['subject_missing','subject_ambiguous','date_ambiguous','date_invalid']);
  assert.deepEqual(here[1].options,['park','school']);
  assert.equal(out.claims.some(row=>row.source.turn==='extra'),false);
  assert.ok(out.issues.some(row=>row.reason==='date_missing'));
});

test('changing a recorded alias invalidates only the extracted statements that used it',()=>{
  const before=corpus();
  const update={kind:'alias',entity:'works',from:'机修厂',to:'老机修所'};
  const result=revise(before,{base:sha(before),updates:[update]});
  assert.equal(result.changed,1);
  assert.notEqual(result.before,result.after);
  assert.equal(before.entities[0].aliases[0],'机修厂');
  const out=extract(result.corpus);
  assert.ok(out.claims.some(row=>row.source.quote.includes('澄湾机修厂')));
  assert.ok(out.issues.some(row=>row.reason==='subject_missing'));
});

test('multiple text edits use original offsets and cannot cut through a composed glyph',()=>{
  const before=corpus();
  const original=before.interviews[0].turns[1].text;
  const replace=(a,b,value)=>({kind:'replace_text',interview:'w-a',turn:'t1',start:a,end:b,before:original.slice(a,b),after:value});
  const key=original.indexOf('１９８２');
  const later=original.lastIndexOf('2001');
  const patched=revise(before,{base:sha(before),updates:[replace(later,later+4,'2002'),replace(key,key+4,'1980')]});
  const txt=patched.corpus.interviews[0].turns[1].text;
  assert.match(txt,/1980年投产/u);
  assert.match(txt,/2002年停办/u);
  assert.throws(()=>revise(before,{base:sha(before),updates:[replace(1,2,'字')]}),{code:'text'});
  assert.throws(()=>revise(before,{base:'0'.repeat(64),updates:[replace(key,key+4,'1980')]}),{code:'patch_stale'});
  assert.throws(()=>revise(before,{base:sha(before),updates:[replace(key,key+4,'1980'),replace(key+2,key+4,'88')]}),{code:'patch_range'});
});

test('search scopes its corpus and ranks eligible material consistently across paging',()=>{
  const input=corpus();
  const first=search(input,{query:'机修厂搬迁',audience:'public',from:1988,to:1988,limit:1});
  const all=search(input,{query:'机修厂搬迁',audience:'public',from:1988,to:1988});
  assert.equal(all.total,2);
  assert.equal(first.next,1);
  assert.deepEqual(first.items[0],all.items[0]);
  const rest=search(input,{query:'机修厂搬迁',audience:'public',from:1988,to:1988,offset:1});
  assert.deepEqual(rest.items,[all.items[1]]);
  assert.ok(search(input,{query:'北库',audience:'internal'}).items[0].quote.includes('北库'));
  assert.equal(search(input,{query:'北库',audience:'public'}).total,0);
  assert.throws(()=>search(input,{query:'？'}),{code:'query'});
});

test('concordance exposes a competing alias and never returns a private source publicly',()=>{
  const input=corpus();
  const result=concordance(input,{subject:'school',length:2,limit:20});
  assert.ok(result.rows.some(row=>row.phrase==='望桥' && row.otherMatches.includes('park')));
  assert.ok(result.rows.every(row=>row.interview!=='w-d' && row.before.length<=4 && row.after.length<=4));
  const report=coverage(input);
  assert.ok(report.aliases.some(row=>row.term==='望桥' && row.unresolved>=1));
  assert.ok(report.unresolved.some(row=>row.reason==='date_missing'));
});
