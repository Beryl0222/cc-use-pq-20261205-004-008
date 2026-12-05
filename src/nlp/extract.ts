import type { Access, Corpus, Interview, Relation, Turn } from '../corpus/corpus.js';
import { sha } from '../corpus/validate.js';
import { findDates, type DateHit, type Interval } from './date.js';
import { ExtractLexicon, type Action, type Mention } from './lexicon.js';
import { clauses, OffsetText, overlaps, type Clause, type Span } from './offset.js';

export type Stance = 'affirmed' | 'negated' | 'reported' | 'uncertain';

export interface Source extends Span {
  interview: string;
  turn: string;
  contributor: string;
  recordGroup: string;
  access: Access;
  quote: string;
}

export interface Claim {
  id: string;
  subject: string;
  relation: Relation;
  when: Interval;
  stance: Stance;
  source: Source;
  subjectSpan: Span;
  verbSpan: Span;
  dateSpan: Span;
}

export interface Issue {
  reason: 'subject_missing' | 'subject_ambiguous' | 'date_invalid' | 'date_missing' | 'date_ambiguous';
  relation: Relation;
  source: Source;
  options: string[];
}

export interface Extraction {
  claims: Claim[];
  issues: Issue[];
}

function absolute(clause: Clause, span: Span): Span {
  return { start: span.start + clause.start, end: span.end + clause.start };
}

function sourceOf(interview: Interview, turn: Turn, clause: Clause): Source {
  return {
    interview: interview.id, turn: turn.id,
    contributor: interview.contributor, recordGroup: interview.recordGroup,
    access: interview.access, start: clause.start,end:clause.end,quote:clause.text,
  };
}

function nearestSubject(candidates: Mention[], verb: Action, begin: number): Mention[] {
  const eligible = candidates.filter(value => value.end <= verb.start && value.start >= begin);
  const nearest = eligible.at(-1);
  if (!nearest) {
    return [];
  }
  const prior = eligible.at(-2);
  if (prior && nearest.start - prior.end <= 3) {
    return [prior,nearest];
  }
  return [nearest];
}

function precedingDate(dates: DateHit[], verb: Action, from: number, until: number) {
  const before = dates.filter(d => d.end <= verb.start && d.start >= from);
  if (before.length) {
    return before;
  }
  return dates.filter(d => d.start >= verb.end && d.end <= until);
}

export function stance(prefix: string, suffix: string): Stance {
  if (/听说|据说|转述|别人说|reported|allegedly/iu.test(prefix)) {
    return 'reported';
  }
  if (/记不清|不确定|可能|大概|也许|perhaps/iu.test(prefix + suffix)) {
    return 'uncertain';
  }
  if (/(?:没有|未曾|未能|并未|没|从未|并没有|not\s*|never\s*)$/iu.test(prefix.trimEnd())) {
    return 'negated';
  }
  return 'affirmed';
}

function scan(
  lexicon: ExtractLexicon, interview: Interview, turn: Turn, clause: Clause, out: Extraction,
): void {
  const normalized = new OffsetText(clause.text);
  const mentions = lexicon.mentions(normalized);
  const actions = lexicon.actions(normalized).filter(hit => !mentions.some(mention => overlaps(hit,mention)));
  const dates = findDates(normalized,interview.capturedYear);
  const source = sourceOf(interview,turn,clause);
  for (const [i,verb] of actions.entries()) {
    const begin = actions[i-1]?.end ?? 0;
    const end = actions[i+1]?.start ?? clause.text.length;
    const governingText = clause.text.slice(begin,verb.start);
    const candidate = nearestSubject(mentions,verb,begin);
    const entities = [...new Set(candidate.flatMap(item => item.entities.map(e => e.id)))].sort();
    const datesNear = precedingDate(dates.hits,verb,begin,end);
    const fault = !entities.length ? 'subject_missing'
      : entities.length > 1 ? 'subject_ambiguous'
      : dates.invalid.some(span => span.start >= begin && span.end <= end) ? 'date_invalid'
      : datesNear.length === 0 ? 'date_missing'
      : datesNear.length > 1 ? 'date_ambiguous' : null;
    if (fault) {
      out.issues.push({ reason:fault,relation:verb.value,source,options:entities });
      continue;
    }
    const when = datesNear[0]!;
    const subject = entities[0]!;
    const subjectSpan = absolute(clause,candidate[0]!);
    const verbSpan = absolute(clause,verb);
    const dateSpan = absolute(clause,when);
    const representation = {
      subject,relation:verb.value,when:when.interval,
      stance:stance(governingText,clause.text.slice(verb.end,end)),source,subjectSpan,verbSpan,dateSpan,
    };
    out.claims.push({id:sha(representation),...representation});
  }
}

export function extract(corpus: Corpus): Extraction {
  const out: Extraction = { claims:[], issues:[] };
  const lexicon = new ExtractLexicon(corpus.entities);
  for (const interview of corpus.interviews) {
    for (const turn of interview.turns) {
      if (turn.role !== 'witness') {
        continue;
      }
      for (const clause of clauses(turn.text)) {
        scan(lexicon,interview,turn,clause,out);
      }
    }
  }
  return out;
}
