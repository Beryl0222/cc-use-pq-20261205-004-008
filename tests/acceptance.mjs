import assert from 'node:assert/strict';
import { mkdirSync,mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approval,file,raw,run } from './support.mjs';

const path=mkdtempSync(join(tmpdir(),'oral-edition-'));
try {
  const original='fixtures/harbor.json';
  const journal=join(path,'journal');
  mkdirSync(journal);
  const request=file(join(path,'request.json'),{kind:'complete',audience:'public'});
  const output=join(path,'edition');
  const before=run(['analyze',original]);
  const event=before.events.find(e=>e.id==='works:move');
  assert.equal(event.status,'contradicted');
  assert.equal(before.events.find(e=>e.id==='works:open').witnesses.size,2);
  assert.equal(run(['issue',original,journal,request,output],2).code,'edition_blocked');
  const claim=event.claims.find(c=>c.source.interview==='w-a' && c.stance==='affirmed');
  const change=file(join(path,'change.json'),{request:'approve-move',expected:null,operation:{action:'set',choice:approval(event,[claim.id])}});
  const first=run(['decision',original,journal,change]);
  assert.equal(first.replay,false);
  assert.equal(run(['decision',original,journal,change]).replay,true);
  assert.equal(run(['preview',original,journal,request]).canIssue,true);
  const edition=run(['issue',original,journal,request,output]);
  const verified=run(['verify',output,edition.manifestSha]);
  assert.equal(verified.events,3);
  const exported=JSON.parse(readFileSync(join(output,'edition.json'),'utf8'));
  assert.ok(exported.items.find(e=>e.event==='works:move').evidence[0].quote.includes('1988年搬迁'));
  assert.doesNotMatch(JSON.stringify(exported),/北库/u);
  const key=run(['fingerprint',original]).sha256;
  const revision=file(join(path,'correction.json'),{base:key,updates:[{kind:'access',interview:'w-a',from:'public',to:'internal'}]});
  const revised=run(['revise',original,revision]);
  const after=file(join(path,'after.json'),revised.corpus);
  const compared=run(['compare',original,after,journal]);
  assert.equal(compared.decisions[0].state,'stale');
  assert.equal(run(['issue',after,journal,request,join(path,'new')],2).code,'edition_blocked');
  assert.equal(run(['verify',output,edition.manifestSha]).events,3);
  const query=file(join(path,'search.json'),{query:'北库',audience:'public'});
  assert.equal(run(['search',after,query]).total,0);
  console.log(JSON.stringify({archive:revised.corpus.archive,issuedEvents:verified.events,
    manifest:edition.manifestSha,sourceChangeInvalidatedDecision:true}));
} finally {
  rmSync(path,{recursive:true,force:true});
}
