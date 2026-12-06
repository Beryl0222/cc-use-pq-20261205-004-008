import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCorpus } from '../dist/corpus/corpus.js';
import { sha } from '../dist/corpus/validate.js';
import { extract } from '../dist/nlp/extract.js';
import { events } from '../dist/chronicle/events.js';
import { run, raw, approval, file } from './support.mjs';

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'branch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const space = join(dir, 'ws');
  const corpusPath = join(dir, 'corpus.json');
  writeFileSync(corpusPath, JSON.stringify(raw()), 'utf8');
  run(['workspace-init', space, corpusPath]);
  return { dir, space, corpusPath };
}

const moveText = '机修厂1988年搬迁。';
const closeText = '望桥工读学校2001年停办。';

test('branches derive from the same base and keep independent fingerprints', t => {
  const { space, corpusPath } = workspace(t);
  const base = readCorpus(JSON.parse(readFileSync(corpusPath, 'utf8')));
  assert.deepEqual(run(['branch-open', space, 'desk-alpha']), { branch: 'desk-alpha', base: sha(base) });
  run(['branch-open', space, 'desk-beta']);
  const status = run(['branch-status', space]);
  assert.deepEqual(status.branches.map(b => b.branch).sort(), ['desk-alpha', 'desk-beta', 'main']);
  assert.ok(status.branches.every(b => b.corpus === status.base));
});

test('independent corrections merge cleanly while a same-span edit is reported as text overlap', t => {
  const { dir, space } = workspace(t);
  run(['branch-open', space, 'desk-alpha']);
  run(['branch-open', space, 'desk-beta']);
  const baseKey = run(['fingerprint', join(dir, 'corpus.json')]).sha256;
  const wA = raw().interviews.find(i => i.id === 'w-a');
  const t1 = wA.turns.find(x => x.id === 't1').text;
  const closeStart = t1.indexOf(closeText);

  // 第一位档案员：把“停办”转录更正为“搬迁”（同一事件的重新认定）。
  const alphaPatch = file(join(dir, 'alpha.json'), {
    request: 'alpha-close-to-move', base: baseKey,
    changes: [{
      kind: 'replace_text', interview: 'w-a', turn: 't1',
      start: closeStart, end: closeStart + closeText.length,
      before: closeText, after: '望桥工读学校2001年搬迁。',
    }],
  });
  const alpha = run(['branch-correct', space, 'desk-alpha', alphaPatch]);
  assert.equal(alpha.replay, false);

  // 第二位档案员在另一处独立更正（不同文本、不同事件），应能独立成立。
  const betaPatch = file(join(dir, 'beta.json'), {
    request: 'beta-open-wording', base: baseKey,
    changes: [{
      kind: 'replace_text', interview: 'w-c', turn: 't1', start: 0, end: 3,
      before: '望桥1', after: '望桥货运场1',
    }],
  });
  run(['branch-correct', space, 'desk-beta', betaPatch]);
  const betaHead = run(['branch-status', space]).branches.find(b => b.branch === 'desk-beta').corpus;

  // 同一段引文再改一次（与 alpha 重叠），合并时必须报 text_overlap 而非静默覆盖。
  const overlap = file(join(dir, 'overlap.json'), {
    request: 'beta-overlap', base: betaHead,
    changes: [{
      kind: 'replace_text', interview: 'w-a', turn: 't1',
      start: closeStart, end: closeStart + closeText.length,
      before: closeText, after: '望桥工读学校2001年合并。',
    }],
  });
  run(['branch-correct', space, 'desk-beta', overlap]);

  const report = run(['branch-merge', space, 'main', 'desk-alpha', 'merge-alpha']);
  assert.equal(report.report.conflicts.length, 0);
  assert.deepEqual(report.report.applied.map(a => a.kind), ['correction']);

  const second = run(['branch-merge', space, 'main', 'desk-beta', 'merge-beta']);
  const codes = second.report.conflicts.map(c => c.code);
  assert.ok(codes.includes('text_overlap'));
  const clash = second.report.conflicts.find(c => c.code === 'text_overlap');
  assert.equal(clash.basis.interview, 'w-a');
  // 与更正无关的 w-c 修改照常并入。
  assert.ok(second.report.applied.some(a => a.source === 'beta-open-wording'));

  // 重放同一合并请求不新增记录。
  const replay = run(['branch-merge', space, 'main', 'desk-beta', 'merge-beta']);
  assert.equal(replay.replay, true);
  assert.equal(replay.report.digest, second.report.digest);
});

test('incompatible editorial interpretations of the same testimony are surfaced with their basis', t => {
  const { dir, space, corpusPath } = workspace(t);
  run(['branch-open', space, 'desk-alpha']);
  run(['branch-open', space, 'desk-beta']);
  const base = readCorpus(JSON.parse(readFileSync(corpusPath, 'utf8')));
  const list = events(base, extract(base));
  const move = list.find(e => e.id === 'works:move');
  const open = list.find(e => e.id === 'works:open');
  const wA = move.claims.find(c => c.source.interview === 'w-a' && c.stance === 'affirmed');

  const alphaChoice = file(join(dir, 'a-decision.json'), {
    request: 'alpha-approve-move', expected: null,
    operation: { action: 'set', choice: approval(move, [wA.id]) },
  });
  run(['branch-decision', space, 'desk-alpha', alphaChoice]);
  // 同一证词、同一事件版本，另一位编辑给出互不相容的解释（暂缓而非批准）。
  const betaChoice = file(join(dir, 'b-decision.json'), {
    request: 'beta-hold-move', expected: null,
    operation: { action: 'set', choice: {
      event: move.id, version: move.version, action: 'hold',
      editor: 'lan', note: '双方说法冲突，暂缓', selected: [],
    } },
  });
  run(['branch-decision', space, 'desk-beta', betaChoice]);
  // 另一条与争议无关的决定，应该随合并保留；它基于 beta 分支的当前代次。
  const betaHead = run(['branch-status', space]).branches.find(b => b.branch === 'desk-beta');
  const betaGeneration = run(['status', join(space, 'desk-beta', 'corpus.json'),
    join(space, 'desk-beta', 'journal')]).generation;
  void betaHead;
  const openChoice = file(join(dir, 'open-decision.json'), {
    request: 'beta-approve-open', expected: betaGeneration,
    operation: { action: 'set', choice: approval(open) },
  });
  run(['branch-decision', space, 'desk-beta', openChoice]);

  run(['branch-merge', space, 'main', 'desk-alpha', 'merge-alpha']);
  const report = run(['branch-merge', space, 'main', 'desk-beta', 'merge-beta']);
  const conflict = report.report.conflicts.find(c => c.event === 'works:move' && c.code === 'incompatible_decisions');
  assert.ok(conflict, '必须指出互不相容的决定');
  assert.equal(conflict.basis.incoming.editor, 'lan');
  assert.equal(conflict.basis.existing.editor, 'mei');
  // 与争议无关的 works:open 决定照常并入，不因整支驳回而丢失。
  assert.ok(report.report.applied.some(a => a.event === 'works:open' && a.kind === 'set'));

  // 同一请求重放不产生第二次审批。
  const again = run(['branch-decision', space, 'desk-alpha', alphaChoice]);
  assert.equal(again.replay, true);
});

test('a decision anchored to an old event version cannot be applied to changed citations', t => {
  const { dir, space } = workspace(t);
  run(['branch-open', space, 'desk-alpha']);
  run(['branch-open', space, 'desk-beta']);
  const baseKey = run(['fingerprint', join(dir, 'corpus.json')]).sha256;
  const base = readCorpus(raw());
  const move = events(base, extract(base)).find(e => e.id === 'works:move');
  const wA = move.claims.find(c => c.source.interview === 'w-a' && c.stance === 'affirmed');

  // alpha 先改动与 works:move 直接相关的引文。
  const t1 = raw().interviews.find(i => i.id === 'w-a').turns.find(x => x.id === 't1').text;
  const start = t1.indexOf(moveText);
  run(['branch-correct', space, 'desk-alpha', file(join(dir, 'mv.json'), {
    request: 'alpha-move-wording', base: baseKey,
    changes: [{ kind: 'replace_text', interview: 'w-a', turn: 't1', start, end: start + moveText.length,
      before: moveText, after: '机修厂1989年搬迁。' }],
  })]);
  // beta 拿着旧版本事件版本号做批准。
  run(['branch-decision', space, 'desk-beta', file(join(dir, 'stale.json'), {
    request: 'beta-stale-move', expected: null,
    operation: { action: 'set', choice: approval(move, [wA.id]) },
  })]);

  run(['branch-merge', space, 'main', 'desk-alpha', 'merge-alpha']);
  const report = run(['branch-merge', space, 'main', 'desk-beta', 'merge-beta']);
  const stale = report.report.conflicts.find(c => c.event === 'works:move');
  assert.ok(stale, '过时决定必须被拦截');
  assert.ok(['stale_decision', 'semantic_shift'].includes(stale.code));
  assert.equal(stale.basis.expected, move.version);
  assert.notEqual(stale.basis.current ?? stale.basis.targetVersion, move.version);
});

test('provenance traces every merged change back to its editing branch and public editions remain comparable', t => {
  const { dir, space, corpusPath } = workspace(t);
  run(['branch-open', space, 'desk-alpha']);
  const baseKey = run(['fingerprint', corpusPath]).sha256;
  const t1 = raw().interviews.find(i => i.id === 'w-a').turns.find(x => x.id === 't1').text;
  const start = t1.indexOf(closeText);
  run(['branch-correct', space, 'desk-alpha', file(join(dir, 'c.json'), {
    request: 'alpha-correction', base: baseKey,
    changes: [{ kind: 'replace_text', interview: 'w-a', turn: 't1', start, end: start + closeText.length,
      before: closeText, after: '望桥工读学校2001年搬迁。' }],
  })]);
  // 同支再留一条审校决定，溯源应同时给出更正稿与审批请求。
  const head = readCorpus(JSON.parse(readFileSync(join(space, 'desk-alpha', 'corpus.json'), 'utf8')));
  const closeEvent = events(head, extract(head)).find(e => e.id === 'school:move' || e.id === 'school:close');
  if (closeEvent) {
    run(['branch-decision', space, 'desk-alpha', file(join(dir, 'd.json'), {
      request: 'alpha-hold-school', expected: null,
      operation: { action: 'set', choice: {
        event: closeEvent.id, version: closeEvent.version, action: 'hold',
        editor: 'mei', note: '等待补充见证', selected: [],
      } },
    })]);
  }
  const merged = run(['branch-merge', space, 'main', 'desk-alpha', 'merge-alpha']);
  assert.equal(merged.report.corpusAfter, run(['branch-status', space]).branches.find(b => b.branch === 'main').corpus);

  const trail = run(['branch-explain', space, 'main', file(join(dir, 'q.json'),
    { interview: 'w-a', turn: 't1', start, end: start + closeText.length })]);
  assert.ok(trail.origins.some(o => o.branch === 'desk-alpha' && o.source === 'alpha-correction'));
  if (closeEvent) {
    assert.ok(trail.origins.some(o => o.source === 'alpha-hold-school' && o.kind === 'set'));
  }
  assert.equal(trail.quote, '望桥工读学校2001年搬迁。');

  // 合并后的主语料仍可走既有编发/核验链路，公开稿与旧稿可比对。
  const mainCorpus = JSON.parse(readFileSync(join(space, 'main', 'corpus.json'), 'utf8'));
  const afterPath = file(join(dir, 'after.json'), mainCorpus);
  const compare = run(['compare', corpusPath, afterPath, join(space, 'main', 'journal')]);
  assert.ok(compare.changes.some(c => c.event === 'school:close' || c.event === 'school:move'));
  const journal = join(space, 'main', 'journal');
  mkdirSync(journal, { recursive: true });
  const request = file(join(dir, 'edition.json'), { kind: 'eligible', audience: 'public' });
  const output = join(dir, 'edition');
  const issued = run(['issue', afterPath, journal, request, output]);
  assert.equal(run(['verify', output, issued.manifestSha]).archive, 'harbor-voices');
});

test('correction requests are idempotent and guarded against a moved branch base', t => {
  const { dir, space } = workspace(t);
  run(['branch-open', space, 'desk-alpha']);
  const baseKey = run(['fingerprint', join(dir, 'corpus.json')]).sha256;
  const t1 = raw().interviews.find(i => i.id === 'w-c').turns.find(x => x.id === 't1').text;
  const payload = {
    request: 'wc-wording', base: baseKey,
    changes: [{ kind: 'replace_text', interview: 'w-c', turn: 't1', start: 0, end: 3,
      before: t1.slice(0, 3), after: '望桥货运场1' }],
  };
  const first = run(['branch-correct', space, 'desk-alpha', file(join(dir, 'p1.json'), payload)]);
  assert.equal(first.replay, false);
  assert.equal(run(['branch-correct', space, 'desk-alpha', file(join(dir, 'p2.json'), payload)]).replay, true);
  // 同一编号换成别的改动必须被拒绝。
  const tampered = { ...payload, changes: [{ ...payload.changes[0], after: '望桥货运站1' }] };
  assert.equal(run(['branch-correct', space, 'desk-alpha', file(join(dir, 'p3.json'), tampered)], 2).code, 'request');
  // 基线已经前进，旧指纹的新请求不能再套用。
  assert.equal(run(['branch-correct', space, 'desk-alpha', file(join(dir, 'p4.json'),
    { ...payload, request: 'late' })], 2).code, 'patch_stale');
  assert.ok(existsSync(join(space, 'desk-alpha', 'patches', 'p000001.json')));
});
