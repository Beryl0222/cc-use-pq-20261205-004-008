import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync,readFileSync,readdirSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { Journal,readChange } from '../dist/desk/journal.js';
import { buildEdition,readRequest } from '../dist/desk/edition.js';
import { issue,verify } from '../dist/export/edition-pack.js';
import { approval,dataset,folder,file,raw,run } from './support.mjs';

const request=(choice,request='first',expected=null)=>({request,expected,operation:{action:'set',choice}});

test('journal replays an identical request and does not duplicate its revision',t=>{
  const {input,events}=dataset();
  const space=folder(t);
  const journal=new Journal(space,input);
  const choice=approval(events.find(e=>e.id==='works:open'));
  const payload=readChange(request(choice));
  const first=journal.commit(payload);
  const again=new Journal(space,input).commit(payload);
  assert.equal(again.replay,true);
  assert.deepEqual(again.receipt,first.receipt);
  assert.deepEqual(journal.load().decisions,[choice]);
  assert.equal(readdirSync(space).length,1);
  assert.throws(()=>journal.commit(readChange(request({...choice,note:'另外约访核实'}))),{code:'request'});
});

test('a stale editor cannot overwrite newer decisions and withdrawal is auditable',t=>{
  const {input,events}=dataset();
  const journal=new Journal(folder(t),input);
  const choice=approval(events.find(e=>e.id==='works:open'));
  const first=journal.commit(readChange(request(choice)));
  assert.throws(()=>journal.commit(readChange(request(choice,'second'))),{code:'stale'});
  const next=journal.commit(readChange({request:'withdraw',expected:first.receipt.generation,
    operation:{action:'withdraw',event:choice.event,editor:'mei'}}));
  assert.equal(next.receipt.number,2);
  assert.equal(next.receipt.operation.action,'withdraw');
  const result=journal.status();
  assert.deepEqual(result.decisions,[]);
  assert.equal(result.history[1].parent,first.receipt.generation);
});

test('journal rejects a modified decision and a skipped revision after reopen',t=>{
  const {input,events}=dataset();
  const space=folder(t);
  const journal=new Journal(space,input);
  journal.commit(readChange(request(approval(events.find(e=>e.id==='works:open')))));
  const path=join(space,'r000001','revision.json');
  const receipt=JSON.parse(readFileSync(path,'utf8'));
  receipt.operation.choice.note='改过而未留存摘要';
  writeFileSync(path,JSON.stringify(receipt));
  assert.throws(()=>new Journal(space,input).load(),{code:'journal'});
  const empty=join(space,'empty');
  mkdirSync(empty);
  mkdirSync(join(empty,'r000002'));
  assert.throws(()=>new Journal(empty,input).load(),{code:'journal'});
});

function background(args) {
  return new Promise((resolveExit,reject)=>{
    const child=spawn(process.execPath,[resolve('dist/cli.js'),...args],{stdio:['ignore','pipe','pipe']});
    let out='';
    let err='';
    child.stdout.setEncoding('utf8').on('data',s=>{out+=s});
    child.stderr.setEncoding('utf8').on('data',s=>{err+=s});
    child.once('error',reject);
    child.once('close',code=>resolveExit({code,body:JSON.parse(code===0?out:err)}));
  });
}

test('two editors using the same generation get one durable winner',async t=>{
  const {input,events}=dataset();
  const dir=folder(t);
  const space=join(dir,'journal');
  mkdirSync(space);
  const transcript=file(join(dir,'corpus.json'),raw());
  const choice=approval(events.find(e=>e.id==='works:open'));
  const a=file(join(dir,'a.json'),request(choice,'a'));
  const b=file(join(dir,'b.json'),request({...choice,note:'改由另外一位审读'},'b'));
  const results=await Promise.all([a,b].map(path=>background(['decision',transcript,space,path])));
  assert.deepEqual(results.map(row=>row.code).sort(),[0,2]);
  assert.equal(results.find(row=>row.code===2).body.code,'stale');
  const status=new Journal(space,input).load();
  assert.equal(status.receipts.length,1);
  assert.equal(status.generation,results.find(row=>row.code===0).body.receipt.generation);
});

function staged(input,events) {
  return buildEdition(input,events,[],readRequest({kind:'eligible',audience:'public'},input));
}

test('edition preserves byte hashes and exact quotes without exporting private turns',t=>{
  const {input,events}=dataset();
  const dir=folder(t);
  const edition=staged(input,events);
  const location=join(dir,'edition');
  const result=issue(input,edition,location);
  assert.equal(result.events,2);
  assert.equal(result.omitted,1);
  assert.equal(issue(input,edition,location).manifestSha,result.manifestSha);
  assert.equal(verify(location,result.manifestSha).events,result.events);
  const index=JSON.parse(readFileSync(join(location,'citations.json'),'utf8'));
  assert.ok(index.every(row=>row.interview!=='w-d'));
  assert.ok(index.flatMap(row=>row.snippets).some(row=>row.quote.includes('１９８２')));
  assert.doesNotMatch(readFileSync(join(location,'timeline.md'),'utf8'),/北库/u);
  assert.throws(()=>verify(location,'0'.repeat(64)),{code:'manifest_hash'});
});

test('verifier rejects changed file bytes, extra files and foreign citation text',t=>{
  const {input,events}=dataset();
  const dir=folder(t);
  const location=join(dir,'edition');
  const edition=staged(input,events);
  issue(input,edition,location);
  const md=join(location,'timeline.md');
  const original=readFileSync(md,'utf8');
  writeFileSync(md,original.replace('工读学校','工读小校'));
  assert.throws(()=>verify(location),{code:'payload_hash'});
  writeFileSync(md,original);
  writeFileSync(join(location,'untracked.txt'),'extra');
  assert.throws(()=>verify(location),{code:'file_set'});
  const changed=structuredClone(edition);
  changed.items[0].evidence[0].quote='非原本引文';
  assert.throws(()=>issue(input,changed,join(dir,'rejected')),{code:'citation'});
});

test('an occupied destination is protected and the exact issue can be retried elsewhere',t=>{
  const {input,events}=dataset();
  const dir=folder(t);
  const news=staged(input,events);
  const occupied=join(dir,'occupied');
  mkdirSync(occupied);
  writeFileSync(join(occupied,'other.txt'),'already used');
  assert.throws(()=>issue(input,news,occupied),{code:'exists'});
  assert.equal(readFileSync(join(occupied,'other.txt'),'utf8'),'already used');
  const recovered=issue(input,news,join(dir,'recovered'));
  assert.equal(verify(recovered.folder).manifestSha,recovered.manifestSha);
  assert.deepEqual(readdirSync(dir).sort(),['occupied','recovered']);
});

test('input and CLI errors distinguish edition failure from bad byte encoding',t=>{
  const dir=folder(t);
  const bad=join(dir,'empty.json');
  writeFileSync(bad,Buffer.from([255,0]));
  assert.equal(run(['analyze',bad],2).code,'utf8');
  writeFileSync(bad,'invalid JSON');
  assert.equal(run(['analyze',bad],2).code,'parse');
  assert.equal(run(['analyze'],2).code,'usage');
});
