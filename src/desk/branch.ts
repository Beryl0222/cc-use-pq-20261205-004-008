import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Corpus } from '../corpus/corpus.js';
import { canonical, hash, id, InputError, int, keys, list, obj, one, sha, text } from '../corpus/validate.js';
import { readCorpus } from '../corpus/corpus.js';
import { corpusInput } from '../corpus/revision.js';
import { extract } from '../nlp/extract.js';
import { events, type Event } from '../chronicle/events.js';
import { Journal } from './journal.js';

export type Correction =
  | { kind:'replace_text'; interview:string; turn:string; start:number; end:number; before:string; after:string }
  | { kind:'access'; interview:string; from:'public'|'internal'; to:'public'|'internal' }
  | { kind:'alias'; entity:string; from:string; to:string };

export interface CorrectionReceipt {
  schema: 1;
  id: string;
  number: number;
  branch: string;
  base: string;
  after: string;
  changes: Correction[];
  digest: string;
}

export interface MergeConflict {
  code: 'text_overlap' | 'stale_patch' | 'stale_decision' | 'incompatible_decisions' | 'semantic_shift';
  event?: string;
  branch: string;
  source: string;
  reason: string;
  basis: unknown;
}

export interface AppliedChange {
  branch: string;
  source: string;
  kind: 'correction' | 'set' | 'withdraw';
  event?: string;
}

export interface MergeReport {
  schema: 1;
  id: string;
  number: number;
  source: string;
  base: string;
  parent: string | null;
  corpusBefore: string;
  corpusAfter: string;
  applied: AppliedChange[];
  conflicts: MergeConflict[];
  digest: string;
}

const branchName = (value: unknown, label: string): string => id(value, label);

export function readCorrectionRequest(value: unknown): { id: string; base: string; changes: Correction[] } {
  const row = obj(value, '分支修订');
  keys(row, ['request', 'base', 'changes'], '分支修订');
  const changes = list(row.changes, 1, 300, '资料改动').map(readCorrection);
  return { id: id(row.request, '请求编号'), base: hash(row.base, '资料基线'), changes };
}

function readCorrection(value: unknown): Correction {
  const row = obj(value, '资料改动');
  switch (row.kind) {
    case 'replace_text': {
      keys(row, ['kind', 'interview', 'turn', 'start', 'end', 'before', 'after'], '转录更正');
      const start = int(row.start, 0, 2999, '起点');
      return {
        kind: row.kind, interview: id(row.interview, '访谈'), turn: id(row.turn, '段落'),
        start, end: int(row.end, start + 1, 3000, '终点'),
        before: text(row.before, 3000, '原句'),
        after: row.after === '' ? '' : text(row.after, 3000, '更正内容'),
      };
    }
    case 'access':
      keys(row, ['kind', 'interview', 'from', 'to'], '范围变更');
      return {
        kind: row.kind, interview: id(row.interview, '访谈'),
        from: one(row.from, ['public', 'internal'] as const, '原范围'),
        to: one(row.to, ['public', 'internal'] as const, '新范围'),
      };
    case 'alias':
      keys(row, ['kind', 'entity', 'from', 'to'], '别名变更');
      return {
        kind: row.kind, entity: id(row.entity, '实体'),
        from: text(row.from, 80, '原别名'), to: text(row.to, 80, '新别名'),
      };
    default:
      throw new InputError('update', '不支持的资料变更类型');
  }
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function boundary(value: string, index: number): boolean {
  if (index === 0 || index === value.length) {
    return true;
  }
  return Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(value))
    .some(item => item.index === index);
}

function checkTextPatch(corpus: Corpus, patch: Extract<Correction, { kind: 'replace_text' }>): void {
  const turn = corpus.interviews.find(row => row.id === patch.interview)
    ?.turns.find(row => row.id === patch.turn);
  if (!turn) {
    throw new InputError('patch_stale', '更正段落已不存在');
  }
  if (!boundary(turn.text, patch.start) || !boundary(turn.text, patch.end)
      || patch.end <= patch.start || patch.end > turn.text.length) {
    throw new InputError('patch_range', '更正范围切断一个字素或越界');
  }
  if (turn.text.slice(patch.start, patch.end) !== patch.before || patch.before === patch.after) {
    throw new InputError('patch_stale', '更正的原句已变化或没有改动');
  }
}

function checkOtherPatch(corpus: Corpus, patch: Correction): void {
  if (patch.kind === 'access') {
    const item = corpus.interviews.find(row => row.id === patch.interview);
    if (!item || item.access !== patch.from || patch.from === patch.to) {
      throw new InputError('patch_stale', '原访谈范围已变化');
    }
  } else if (patch.kind === 'alias') {
    const item = corpus.entities.find(row => row.id === patch.entity);
    const at = item?.aliases.indexOf(patch.from) ?? -1;
    if (!item || at < 0 || patch.from === patch.to) {
      throw new InputError('patch_stale', '原实体别名已变化');
    }
  }
}

function applyPatch(corpus: Corpus, patch: Correction): void {
  if (patch.kind === 'replace_text') {
    const turn = corpus.interviews.find(row => row.id === patch.interview)!
      .turns.find(row => row.id === patch.turn)!;
    turn.text = turn.text.slice(0, patch.start) + patch.after + turn.text.slice(patch.end);
  } else if (patch.kind === 'access') {
    corpus.interviews.find(row => row.id === patch.interview)!.access = patch.to;
  } else {
    const entity = corpus.entities.find(row => row.id === patch.entity)!;
    entity.aliases[entity.aliases.indexOf(patch.from)] = patch.to;
  }
}

function receiptDigest(receipt: Omit<CorrectionReceipt, 'digest'>): string {
  const { digest, ...body } = { ...receipt, digest: '' };
  void digest;
  return sha(body);
}

function reportDigest(report: Omit<MergeReport, 'digest'>): string {
  const { digest, ...body } = { ...report, digest: '' };
  void digest;
  return sha(body);
}

export class BranchWorkspace {
  readonly path: string;

  constructor(path: string) {
    this.path = resolve(path);
    if (!lstatSync(this.path).isDirectory()) {
      throw new InputError('workspace', '分支工作区须为既有普通目录');
    }
  }

  private file(part: string): string {
    return join(this.path, part);
  }

  init(base: Corpus): { workspace: string; base: string } {
    if (existsSync(this.file('base.json')) || readdirSync(this.path).length) {
      throw new InputError('workspace', '工作区已初始化或非空');
    }
    const root = sha(base);
    mkdirSync(this.file('main'));
    mkdirSync(this.file('main/journal'));
    mkdirSync(this.file('main/patches'));
    mkdirSync(this.file('main/merges'));
    writeFileSync(this.file('base.json'), canonical(base) + '\n');
    writeFileSync(this.file('main/corpus.json'), canonical(base) + '\n');
    return { workspace: this.path, base: root };
  }

  /** 若工作区目录尚不存在则创建，随后初始化。 */
  static initialize(path: string, base: Corpus): { workspace: string; base: string } {
    const resolved = resolve(path);
    if (!existsSync(resolved)) {
      mkdirSync(resolved, { recursive: true });
    }
    return new BranchWorkspace(resolved).init(base);
  }

  private requireBranch(branch: string): string {
    const dir = this.file(branch);
    if (!lstatSync(dir).isDirectory()
        || !lstatSync(join(dir, 'corpus.json')).isFile()
        || !lstatSync(join(dir, 'journal')).isDirectory()
        || !lstatSync(join(dir, 'patches')).isDirectory()) {
      throw new InputError('branch', '分支不存在或结构不完整 ' + branch);
    }
    return dir;
  }

  base(): Corpus {
    return readCorpus(readJson(this.file('base.json')));
  }

  open(branch: unknown, from = 'main'): { branch: string; base: string } {
    const name = branchName(branch, '分支名');
    this.requireBranch(from);
    if (existsSync(this.file(name))) {
      throw new InputError('branch', '分支已经存在 ' + name);
    }
    const seed = this.corpus(from);
    const dir = this.file(name);
    mkdirSync(join(dir, 'journal'), { recursive: true });
    mkdirSync(join(dir, 'patches'), { recursive: true });
    mkdirSync(join(dir, 'merges'), { recursive: true });
    writeFileSync(join(dir, 'corpus.json'), canonical(seed) + '\n');
    return { branch: name, base: sha(seed) };
  }

  corpus(branch: string): Corpus {
    this.requireBranch(branch);
    return readCorpus(readJson(join(this.requireBranch(branch), 'corpus.json')));
  }

  journal(branch: string): Journal {
    const dir = this.requireBranch(branch);
    return new Journal(join(dir, 'journal'), this.corpus(branch));
  }

  private patchLedger(branch: string): CorrectionReceipt[] {
    const dir = join(this.requireBranch(branch), 'patches');
    return readdirSync(dir).filter(name => /^p\d{6}\.json$/u.test(name)).sort()
      .map(name => this.readPatch(branch, name));
  }

  private readPatch(branch: string, name: string): CorrectionReceipt {
    const row = obj(readJson(join(this.requireBranch(branch), 'patches', name)), '更正记录');
    keys(row, ['schema', 'id', 'number', 'branch', 'base', 'after', 'changes', 'digest'], '更正记录');
    const receipt = row as unknown as CorrectionReceipt;
    if (receipt.schema !== 1 || receipt.branch !== branch
        || name !== 'p' + String(receipt.number).padStart(6, '0') + '.json'
        || receiptDigest(receipt) !== receipt.digest) {
      throw new InputError('ledger', '更正记录指纹或编号不符');
    }
    return receipt;
  }

  private mergeLedger(branch: string): MergeReport[] {
    const dir = join(this.requireBranch(branch), 'merges');
    return readdirSync(dir).filter(name => /^m\d{6}\.json$/u.test(name)).sort()
      .map(name => this.readMerge(branch, name));
  }

  private readMerge(branch: string, name: string): MergeReport {
    const row = obj(readJson(join(this.requireBranch(branch), 'merges', name)), '合并记录');
    keys(row, ['schema', 'id', 'number', 'source', 'base', 'parent', 'corpusBefore', 'corpusAfter',
      'applied', 'conflicts', 'digest'], '合并记录');
    const report = row as unknown as MergeReport;
    if (report.schema !== 1 || name !== 'm' + String(report.number).padStart(6, '0') + '.json'
        || reportDigest(report) !== report.digest) {
      throw new InputError('ledger', '合并记录指纹或编号不符');
    }
    return report;
  }

  /** 在分支上递交一份转写/范围/别名更正；同一请求重放不产生新记录。 */
  correct(branch: string, request: { id: string; base: string; changes: Correction[] }): { receipt: CorrectionReceipt; replay: boolean } {
    const dir = this.requireBranch(branch);
    const ledger = this.patchLedger(branch);
    const prior = ledger.find(row => row.id === request.id);
    if (prior) {
      if (prior.base !== request.base || canonical(prior.changes) !== canonical(request.changes)) {
        throw new InputError('request', '请求编号已经用于其他更正');
      }
      return { receipt: prior, replay: true };
    }
    const corpus = this.corpus(branch);
    if (request.base !== sha(corpus)) {
      throw new InputError('patch_stale', '资料指纹与分支当前版本不一致');
    }
    const textKeys = new Set<string>();
    const otherKeys = new Set<string>();
    for (const patch of request.changes) {
      const key = patch.kind === 'replace_text'
        ? 't:' + patch.interview + ':' + patch.turn
        : patch.kind === 'access' ? 's:' + patch.interview : 'a:' + patch.entity + ':' + patch.from;
      if ((patch.kind === 'replace_text' ? textKeys : otherKeys).has(key)) {
        throw new InputError('duplicate', '请求重复改动同一条目');
      }
      (patch.kind === 'replace_text' ? textKeys : otherKeys).add(key);
      if (patch.kind === 'replace_text') {
        checkTextPatch(corpus, patch);
      } else {
        checkOtherPatch(corpus, patch);
      }
    }
    for (const patch of [...request.changes].sort((a, b) =>
      a.kind === 'replace_text' && b.kind === 'replace_text' ? b.start - a.start : 0)) {
      applyPatch(corpus, patch);
    }
    const checked = readCorpus(corpusInput(corpus));
    const number = ledger.length + 1;
    const receipt: CorrectionReceipt = {
      schema: 1, id: request.id, number, branch,
      base: request.base, after: sha(checked), changes: request.changes, digest: '',
    };
    receipt.digest = receiptDigest(receipt);
    writeFileSync(join(dir, 'patches', 'p' + String(number).padStart(6, '0') + '.json'),
      canonical(receipt) + '\n');
    writeFileSync(join(dir, 'corpus.json'), canonical(checked) + '\n');
    return { receipt, replay: false };
  }

  private static eventMap(corpus: Corpus): Map<string, Event> {
    return new Map(events(corpus, extract(corpus)).map(event => [event.id, event]));
  }

  /**
   * 三方合并 source 分支到目标分支。能够独立成立的修改直接并入；
   * 文本重叠、补丁过时、决定互斥、事件重新认定四类情形列为冲突，不写入。
   */
  merge(target: string, source: string, requestId: string): { report: MergeReport; replay: boolean } {
    if (target === source) {
      throw new InputError('merge', '不能把分支合并进自身');
    }
    const targetDir = this.requireBranch(target);
    this.requireBranch(source);
    const history = this.mergeLedger(target);
    const prior = history.find(row => row.id === requestId);
    if (prior) {
      if (prior.source !== source) {
        throw new InputError('request', '请求编号已经用于其他合并');
      }
      return { report: prior, replay: true };
    }

    const base = this.base();
    const baseTurns = new Map<string, string>();
    for (const interview of base.interviews) {
      for (const turn of interview.turns) {
        baseTurns.set(interview.id + ':' + turn.id, turn.text);
      }
    }
    const targetCorpus = this.corpus(target);
    const sourceCorpus = this.corpus(source);
    const merged = structuredClone(targetCorpus);
    const conflicts: MergeConflict[] = [];
    const applied: AppliedChange[] = [];

    const sourcePatches = this.patchLedger(source).flatMap(receipt =>
      receipt.changes.map(change => ({ change, source: receipt.id })));
    // 目标分支已经落地的改动，按“位置/条目 + 内容”识别真正相同的补丁。
    const targetExact = new Set(this.patchLedger(target).flatMap(receipt =>
      receipt.changes.map(change => canonical(change))));

    // 已占用的文本区间：先登记目标分支的全部更正，合并中再追加通过的来源补丁。
    const occupied = new Map<string, { start: number; end: number; source: string }[]>();
    for (const receipt of this.patchLedger(target)) {
      for (const change of receipt.changes) {
        if (change.kind === 'replace_text') {
          const key = change.interview + ':' + change.turn;
          const rows = occupied.get(key) ?? [];
          rows.push({ start: change.start, end: change.end, source: receipt.id });
          occupied.set(key, rows);
        }
      }
    }

    const pendingText = new Map<string, { patch: Extract<Correction, { kind: 'replace_text' }>; origin: string }[]>();
    type OtherChange = Exclude<Correction, Extract<Correction, { kind: 'replace_text' }>>;
    const pendingOther: { change: OtherChange; source: string }[] = [];
    const seenIncoming = new Set<string>();
    for (const { change, source: origin } of sourcePatches) {
      const fingerprint = canonical(change);
      if (targetExact.has(fingerprint) || seenIncoming.has(fingerprint)) {
        continue; // 同一改动两边都有（或源分支内重复），幂等跳过。
      }
      seenIncoming.add(fingerprint);
      if (change.kind === 'replace_text') {
        const key = change.interview + ':' + change.turn;
        const baseText = baseTurns.get(key);
        const turn = merged.interviews.find(row => row.id === change.interview)
          ?.turns.find(row => row.id === change.turn);
        if (baseText === undefined || !turn) {
          conflicts.push({ code: 'stale_patch', branch: source, source: origin,
            reason: '更正段落已不存在，无法落到合并语料', basis: { interview: change.interview, turn: change.turn } });
          continue;
        }
        if (baseText.slice(change.start, change.end) !== change.before) {
          conflicts.push({ code: 'stale_patch', branch: source, source: origin,
            reason: '更正针对的原文在共同基线之后已经变化',
            basis: { interview: change.interview, turn: change.turn, span: [change.start, change.end] } });
          continue;
        }
        // 共同基线原文仍匹配，但目标分支可能已经改过同一引文：这是覆盖冲突而非可重放补丁。
        const clash = (occupied.get(key) ?? []).find(span =>
          change.start < span.end && span.start < change.end);
        if (clash || turn.text.slice(change.start, change.end) !== change.before) {
          conflicts.push({ code: 'text_overlap', branch: source, source: origin,
            reason: '两处改动落在同一引文来源、重新认定同一事件，需要人工取舍',
            basis: { interview: change.interview, turn: change.turn,
              incoming: [change.start, change.end],
              existing: clash ? [clash.start, clash.end] : [change.start, change.end],
              existingSource: clash?.source ?? target } });
          continue;
        }
        const rows = pendingText.get(key) ?? [];
        rows.push({ patch: change, origin });
        pendingText.set(key, rows);
        const spans = occupied.get(key) ?? [];
        spans.push({ start: change.start, end: change.end, source: origin });
        occupied.set(key, spans);
      } else {
        pendingOther.push({ change: change as OtherChange, source: origin });
      }
    }

    // 非文本改动按同一键去重，互不相容则报冲突。
    const otherSeen = new Map<string, { change: OtherChange; source: string }>();
    for (const item of pendingOther) {
      const change = item.change;
      const key = change.kind === 'access' ? 's:' + change.interview : 'a:' + change.entity + ':' + change.from;
      const earlier = otherSeen.get(key);
      if (earlier && canonical(earlier.change) !== canonical(change)) {
        conflicts.push({ code: 'incompatible_decisions', branch: source, source: item.source,
          reason: '同一范围或别名存在互不相容的改动', basis: { key, incoming: change, existing: earlier.change } });
        continue;
      }
      otherSeen.set(key, item);
      try {
        checkOtherPatch(merged, change);
        applyPatch(merged, change);
        applied.push({ branch: source, source: item.source, kind: 'correction' });
      } catch (error) {
        conflicts.push({ code: 'stale_patch', branch: source, source: item.source,
          reason: error instanceof Error ? error.message : String(error), basis: change });
      }
    }

    // 文本补丁自后向前应用，避免位移。
    for (const rows of pendingText.values()) {
      for (const item of [...rows].sort((a, b) => b.patch.start - a.patch.start)) {
        const change = item.patch;
        try {
          checkTextPatch(merged, change);
          applyPatch(merged, change);
          applied.push({ branch: source, source: item.origin, kind: 'correction' });
        } catch (error) {
          conflicts.push({ code: 'stale_patch', branch: source, source: item.origin,
            reason: error instanceof Error ? error.message : String(error), basis: change });
        }
      }
    }

    const mergedChecked = readCorpus(corpusInput(merged));

    // 语义层：即使两段改动落在不同文本，只要触及同一事件且版本变化，就是同一事件被重新认定。
    const baseEvents = BranchWorkspace.eventMap(base);
    const sourceEvents = BranchWorkspace.eventMap(sourceCorpus);
    const targetEvents = BranchWorkspace.eventMap(targetCorpus);
    const touchedBySource = new Set<string>();
    for (const [eventId, event] of sourceEvents) {
      const old = baseEvents.get(eventId);
      if (old && old.version !== event.version) {
        touchedBySource.add(eventId);
      }
    }
    for (const eventId of touchedBySource) {
      const onTarget = targetEvents.get(eventId);
      const onSource = sourceEvents.get(eventId)!;
      if (onTarget && onTarget.version !== onSource.version
          && baseEvents.get(eventId)!.version !== onTarget.version) {
        conflicts.push({ code: 'semantic_shift', event: eventId, branch: source,
          source: this.patchLedger(source).map(r => r.id).join('+'),
          reason: '双方都重新认定了同一事件，依据的引文集合不一致',
          basis: { baseVersion: baseEvents.get(eventId)!.version,
            sourceVersion: onSource.version, targetVersion: onTarget.version } });
      }
    }

    // 合并审校决定：先校验它们在合并语料上的引文是否仍然成立。
    const mergedEvents = BranchWorkspace.eventMap(mergedChecked);
    const sourceReceipts = new Journal(join(this.requireBranch(source), 'journal'), sourceCorpus)
      .load().receipts;
    const targetJournal = new Journal(join(targetDir, 'journal'), mergedChecked);
    const targetState = targetJournal.load();
    const targetRequests = new Set(targetState.receipts.map(r => r.request));
    const current = new Map(targetState.decisions.map(d => [d.event, d]));

    for (const receipt of sourceReceipts) {
      if (targetRequests.has(receipt.request)) {
        continue; // 同一审批不重复登记。
      }
      const op = receipt.operation;
      if (op.action === 'withdraw') {
        if (!current.has(op.event)) {
          conflicts.push({ code: 'stale_decision', event: op.event, branch: source,
            source: receipt.request, reason: '撤回针对的决定在合并语料上不存在', basis: op });
          continue;
        }
        const replay = targetJournal.commit({
          request: receipt.request, expected: targetJournal.load().generation,
          operation: { action: 'withdraw', event: op.event, editor: op.editor },
        });
        void replay;
        current.delete(op.event);
        applied.push({ branch: source, source: receipt.request, kind: 'withdraw', event: op.event });
        continue;
      }
      const choice = op.choice;
      const event = mergedEvents.get(choice.event);
      if (!event) {
        conflicts.push({ code: 'stale_decision', event: choice.event, branch: source,
          source: receipt.request, reason: '决定引用的事件在合并语料中已消失', basis: { version: choice.version } });
        continue;
      }
      if (event.version !== choice.version) {
        const basis = { expected: choice.version, current: event.version,
          changedClaims: event.claims.map(c => c.id) };
        conflicts.push({ code: 'stale_decision', event: choice.event, branch: source,
          source: receipt.request,
          reason: '引文已经变化，不能把旧决定应用到新证词上', basis });
        continue;
      }
      const incumbent = current.get(choice.event);
      if (incumbent && canonical(incumbent) !== canonical(choice)) {
        conflicts.push({ code: 'incompatible_decisions', event: choice.event, branch: source,
          source: receipt.request, reason: '并发分支对同一证词采用了互不相容的解释',
          basis: { incoming: choice, existing: incumbent } });
        continue;
      }
      targetJournal.commit({
        request: receipt.request, expected: targetJournal.load().generation,
        operation: { action: 'set', choice },
      });
      current.set(choice.event, choice);
      applied.push({ branch: source, source: receipt.request, kind: 'set', event: choice.event });
    }

    const number = history.length + 1;
    const report: MergeReport = {
      schema: 1, id: requestId, number, source,
      base: sha(base), parent: history.at(-1)?.digest ?? null,
      corpusBefore: sha(targetCorpus), corpusAfter: sha(mergedChecked),
      applied, conflicts, digest: '',
    };
    report.digest = reportDigest(report);
    writeFileSync(join(targetDir, 'corpus.json'), canonical(mergedChecked) + '\n');
    writeFileSync(join(targetDir, 'merges', 'm' + String(number).padStart(6, '0') + '.json'),
      canonical(report) + '\n');
    return { report, replay: false };
  }

  /** 工作区总览：每个分支的语料指纹、更正数、决定数与合并谱系。 */
  status() {
    const base = this.base();
    const branches = readdirSync(this.path)
      .filter(name => lstatSync(this.file(name)).isDirectory() && name !== 'base.json')
      .sort().map(name => {
        const corpus = this.corpus(name);
        const journal = new Journal(join(this.requireBranch(name), 'journal'), corpus).load();
        return {
          branch: name,
          corpus: sha(corpus),
          corrections: this.patchLedger(name).map(r => ({ id: r.id, after: r.after, changes: r.changes.length })),
          decisions: journal.decisions.map(d => ({ event: d.event, action: d.action, editor: d.editor, version: d.version })),
          merges: this.mergeLedger(name).map(r => ({ id: r.id, source: r.source, conflicts: r.conflicts.length, digest: r.digest })),
        };
      });
    return { workspace: this.path, archive: base.archive, base: sha(base), branches };
  }

  /** 溯源：给出一段引文或一个事件当前来自哪份编辑稿（更正记录或审校请求）。 */
  explain(branch: string, query: unknown) {
    this.requireBranch(branch);
    const row = obj(query, '溯源请求');
    keys(row, ['interview', 'turn', 'start', 'end'], '溯源请求');
    const interview = id(row.interview, '访谈');
    const turn = id(row.turn, '段落');
    const start = int(row.start, 0, 2999, '起点');
    const end = int(row.end, start + 1, 3000, '终点');
    const trail: { branch: string; source: string; kind: AppliedChange['kind']; detail: unknown }[] = [];
    const inspect = (name: string): void => {
      for (const receipt of this.patchLedger(name)) {
        for (const change of receipt.changes) {
          if (change.kind === 'replace_text' && change.interview === interview && change.turn === turn
              && change.start < end && start < change.end) {
            trail.push({ branch: name, source: receipt.id, kind: 'correction', detail: change });
          }
        }
      }
      const journal = new Journal(join(this.requireBranch(name), 'journal'), this.corpus(name)).load();
      for (const receipt of journal.receipts) {
        if (receipt.operation.action === 'set') {
          const choice = receipt.operation.choice;
          trail.push({ branch: name, source: receipt.request, kind: 'set',
            detail: { event: choice.event, action: choice.action, selected: choice.selected } });
        } else {
          trail.push({ branch: name, source: receipt.request, kind: 'withdraw',
            detail: { event: receipt.operation.event, editor: receipt.operation.editor } });
        }
      }
    };
    inspect(branch);
    for (const report of this.mergeLedger(branch)) {
      inspect(report.source);
    }
    const corpus = this.corpus(branch);
    const located = corpus.interviews.find(i => i.id === interview)?.turns.find(t => t.id === turn);
    return {
      branch, anchor: { interview, turn, span: [start, end] },
      quote: located ? located.text.slice(start, end) : null,
      origins: trail,
    };
  }
}
