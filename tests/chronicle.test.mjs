import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEvent,publicEvent } from '../dist/chronicle/events.js';
import { timeline,diagnoseOrdering } from '../dist/chronicle/order.js';
import { independent } from '../dist/chronicle/independence.js';
import { dossier } from '../dist/chronicle/dossier.js';
import { provenance } from '../dist/chronicle/provenance.js';
import { readRequest,buildEdition } from '../dist/desk/edition.js';
import { readDecisions,inspectDecisions,resolveDecision } from '../dist/desk/decision.js';
import { compareCorpora } from '../dist/desk/compare.js';
import { worklist } from '../dist/desk/worklist.js';
import { preview } from '../dist/desk/preview.js';
import { approval,dataset } from './support.mjs';

test('independent direct witnesses corroborate but repeated interview copies count once',()=>{
  const {events}=dataset();
  const entry=events.find(row=>row.id==='works:open');
  assert.equal(entry.status,'corroborated');
  assert.equal(entry.claims.length,3);
  assert.equal(entry.witnesses.size,2);
  assert.deepEqual(entry.date,{lo:1982,hi:1982});
  assert.ok(entry.witnesses.groups.some(rows=>rows.length===2));
  const strict=buildEvent(entry.id,entry.claims,3);
  assert.equal(strict.status,'provisional');
  assert.notEqual(strict.version,entry.version);
});

test('witness kinship is transitive across archive copies and the same contributor',()=>{
  const {events}=dataset();
  const claims=structuredClone(events.find(row=>row.id==='works:open').claims);
  const target=claims.find(row=>row.source.contributor==='worker-b');
  const bridge=claims.find(row=>row.source.interview==='a-copy');
  target.source.recordGroup=bridge.source.recordGroup;
  const grouping=independent(claims);
  assert.equal(grouping.size,1);
  assert.deepEqual(grouping.groups,[claims.map(row=>row.id).sort()]);
  assert.deepEqual(independent([]),{size:0,groups:[]});
});

test('internal evidence can establish a conflict while public projection recalculates it',()=>{
  const {input,events}=dataset();
  const disputed=events.find(row=>row.id==='works:move');
  assert.equal(disputed.status,'contradicted');
  assert.equal(disputed.direct.length,2);
  assert.equal(disputed.conflicting.length,1);
  const permitted=publicEvent(disputed,input.minimumWitnesses);
  assert.equal(permitted.status,'contradicted');
  assert.equal(permitted.direct.length,1);
  const privateItem=events.find(row=>row.id==='park:open');
  assert.equal(publicEvent(privateItem,input.minimumWitnesses),null);
});

test('reported speech does not become additional independent corroboration',()=>{
  const {events}=dataset();
  const entry=events.find(row=>row.id==='school:close');
  const reported=entry.claims.find(row=>row.stance==='reported');
  assert.ok(reported);
  assert.equal(entry.direct.length,2);
  assert.equal(entry.claims.length,3);
  assert.equal(entry.witnesses.size,2);
  const lone=buildEvent(entry.id,[reported],2);
  assert.equal(lone.status,'unconfirmed');
  assert.equal(lone.date,null);
});

test('disjoint first-person years are a conflict even if quotes support the same event',()=>{
  const {events}=dataset(input=>{
    input.interviews[2].turns[0].text='机修厂1987年开办。';
  });
  const entry=events.find(row=>row.id==='works:open');
  assert.equal(entry.date,null);
  assert.equal(entry.status,'contradicted');
  assert.equal(entry.conflicting.length,3);
});

test('timeline assigns overlapping ranges to a shared band without inventing within-band order',()=>{
  const entry=(event,subject,relation,lo,hi)=>({event,subject,relation,date:{lo,hi}});
  const rows=[
    entry('a:close','a','close',1989,1990),
    entry('a:open','a','open',1990,1993),
    entry('b:open','b','open',1992,1995),
    entry('a:move','a','move',1997,1998),
    entry('a:merge','a','merge',1987,1988),
  ];
  assert.deepEqual(timeline(rows).map(b=>[b.from,b.to,b.events.length]),[[1987,1988,1],[1989,1995,3],[1997,1998,1]]);
  assert.deepEqual(diagnoseOrdering(rows),[
    {first:'a:move',second:'a:close',reason:'definitely_reversed'},
    {first:'a:open',second:'a:close',reason:'overlap'},
  ]);
});

test('dossier reconciles supported date bands and clears unrelated entities',()=>{
  const {input}=dataset(r=>{
    r.interviews[2].turns[0].text='机修厂1981年至1984年开办。';
  });
  const value=dossier(input,{subject:'works',audience:'public',relation:'open'});
  assert.equal(value.events.length,1);
  const event=value.events[0];
  assert.equal(event.status,'corroborated');
  assert.deepEqual(event.candidates.map(c=>[c.range.lo,c.range.hi,c.independentWitnesses]),[[1981,1981,1],[1982,1982,2],[1983,1984,1]]);
  assert.equal(event.evidence[0].marked.verb.end>event.evidence[0].marked.verb.start,true);
  assert.equal(value.timeline.length,1);
  assert.throws(()=>dossier(input,{subject:'expired'}),{code:'subject'});
});

test('provenance separates text similarity from archived identity and hides private contributor codes',()=>{
  const {input}=dataset();
  const result=provenance(input,{subject:'works',relation:'open',audience:'public'});
  assert.equal(result.independence.size,2);
  assert.equal(result.links.examined,3);
  assert.ok(result.links.items.some(item=>item.shared==='participant'));
  assert.ok(result.evidence.every(item=>!Object.hasOwn(item,'contributor') && !Object.hasOwn(item,'original')));
  assert.throws(()=>provenance(input,{subject:'park',relation:'open',audience:'public'}),{code:'event'});
  const internal=provenance(input,{subject:'park',relation:'open'});
  assert.equal(internal.evidence[0].contributor,'worker-d');
});

test('editing choice needs evidence within the event and matches current event version',()=>{
  const {events}=dataset();
  const e=events.find(row=>row.id==='works:open');
  const other=events.find(row=>row.id==='school:close');
  assert.equal(resolveDecision(e,approval(e)).date.lo,1982);
  assert.throws(()=>resolveDecision(e,approval(e,[other.direct[0]])),{code:'claim'});
  assert.throws(()=>resolveDecision(e,{...approval(e),version:'0'.repeat(64)}),{code:'stale'});
  assert.throws(()=>readDecisions([approval(e),approval(e)]),{code:'duplicate'});
});

test('editor decisions cannot authorize an internal quote in a public edition',()=>{
  const {events,input}=dataset();
  const e=events.find(row=>row.id==='works:move');
  const restricted=e.claims.find(c=>c.source.access==='internal').id;
  const decision=approval(e,[restricted]);
  const publicResult=buildEdition(input,events,[decision],readRequest({audience:'public',kind:'eligible'},input));
  assert.ok(publicResult.omitted.some(i=>i.event===e.id && i.code==='restricted_evidence'));
  assert.ok(publicResult.items.every(row=>row.evidence.every(c=>c.interview!=='w-d')));
  const internal=buildEdition(input,events,[decision],readRequest({audience:'internal',kind:'eligible'},input));
  assert.ok(internal.items.find(row=>row.event===e.id).evidence[0].quote.includes('北库'));
  assert.throws(()=>buildEdition(input,events,[decision],readRequest({audience:'public',kind:'complete'},input)),{code:'edition_blocked'});
});

test('restricting a requested subject does not silently make an empty edition',()=>{
  const {input,events}=dataset();
  const request=readRequest({audience:'public',kind:'eligible',subjects:['park']},input);
  assert.throws(()=>buildEdition(input,events,[],request),{code:'edition_empty'});
  assert.equal(preview(input,[],request).empty,true);
  assert.equal(preview(input,[],request).canIssue,false);
  assert.throws(()=>readRequest({audience:'public',kind:'eligible',subjects:['unknown']},input),{code:'subject'});
});

test('editing validity is recalculated after a source access change',()=>{
  const before=dataset();
  const after=dataset(raw=>{raw.interviews[2].access='internal';});
  const item=before.events.find(row=>row.id==='works:open');
  const decisions=[approval(item)];
  assert.equal(inspectDecisions(before.events,decisions)[0].state,'valid');
  const compared=compareCorpora(before.input,after.input,decisions);
  assert.equal(compared.decisions[0].state,'stale');
  assert.equal(compared.changes.find(row=>row.event===item.id).datesChanged,false);
  assert.equal(compared.changes.find(row=>row.event===item.id).added.length,1);
  assert.equal(compared.changes.find(row=>row.event===item.id).removed.length,1);
});

test('worklist shows distinct rule and extraction outcomes with stable pages',()=>{
  const {input,events}=dataset();
  const choice=approval(events.find(e=>e.id==='works:open'));
  const page=worklist(input,[choice],{limit:1});
  assert.equal(page.items[0].status,'contradicted');
  assert.equal(page.next,1);
  assert.ok(page.count.extraction>=2);
  const specific=worklist(input,[choice],{status:'corroborated',from:1982,to:1982});
  assert.equal(specific.matched,1);
  assert.equal(specific.items[0].decision.state,'valid');
  assert.throws(()=>worklist(input,[],{from:2001,to:1999}),{code:'range'});
});
