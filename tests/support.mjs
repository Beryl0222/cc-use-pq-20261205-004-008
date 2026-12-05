import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readCorpus } from '../dist/corpus/corpus.js';
import { extract } from '../dist/nlp/extract.js';
import { events } from '../dist/chronicle/events.js';

export function raw() {
  return JSON.parse(readFileSync(new URL('../fixtures/harbor.json',import.meta.url),'utf8'));
}
export function corpus(change=()=>{}) {
  const input=raw();
  change(input);
  return readCorpus(input);
}
export function dataset(change=()=>{}) {
  const input=corpus(change);
  const evidence=extract(input);
  return {input,evidence,events:events(input,evidence)};
}
export function folder(t) {
  const path=mkdtempSync(join(tmpdir(),'memories-'));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  return path;
}
export function file(path,value) {
  writeFileSync(path,JSON.stringify(value),'utf8');
  return path;
}
export function run(args,expected=0) {
  const child=spawnSync(process.execPath,[resolve('dist/cli.js'),...args],{encoding:'utf8'});
  if (child.error) {
    throw child.error;
  }
  assert.equal(child.status,expected,child.stderr);
  return JSON.parse(expected===0 ? child.stdout : child.stderr);
}
export function approval(item,selection=item.direct) {
  return {event:item.id,version:item.version,action:'approve',editor:'mei',note:'联系过第一位见证人',selected:selection};
}
