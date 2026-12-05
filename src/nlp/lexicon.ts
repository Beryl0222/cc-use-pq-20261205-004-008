import type { Entity, Relation } from '../corpus/corpus.js';
import { OffsetText, normalize, type Span } from './offset.js';

interface Pattern<T> {
  term: string;
  value: T;
}
interface State<T> {
  edges: Map<string, number>;
  failure: number;
  outputs: Pattern<T>[];
}

export interface Hit<T> extends Span {
  value: T;
  term: string;
  raw: string;
}

function state<T>(): State<T> {
  return { edges: new Map(), failure: 0, outputs: [] };
}

function wordChar(value: string | undefined): boolean {
  return value !== undefined && /[A-Za-z0-9_]/u.test(value);
}

function validBounds(text: string, start: number, end: number, term: string): boolean {
  return !(wordChar(term[0]) && wordChar(text[start - 1]))
    && !(wordChar(term.at(-1)) && wordChar(text[end]));
}

export class Lexicon<T> {
  private readonly nodes: State<T>[] = [state()];

  constructor(patterns: Pattern<T>[]) {
    for (const raw of patterns) {
      const term = normalize(raw.term);
      if (!term) {
        continue;
      }
      let at = 0;
      for (const key of term.split('')) {
        const node = this.nodes[at]!;
        let next = node.edges.get(key);
        if (next === undefined) {
          next = this.nodes.length;
          this.nodes.push(state());
          node.edges.set(key, next);
        }
        at = next;
      }
      this.nodes[at]!.outputs.push({ term, value: raw.value });
    }
    const queue = [...this.nodes[0]!.edges.values()];
    for (const at of queue) {
      const node = this.nodes[at]!;
      for (const [key, index] of node.edges) {
        queue.push(index);
        let suffix = node.failure;
        while (suffix && !this.nodes[suffix]!.edges.has(key)) {
          suffix = this.nodes[suffix]!.failure;
        }
        const target = this.nodes[index]!;
        target.failure = this.nodes[suffix]!.edges.get(key) ?? 0;
        target.outputs.push(...this.nodes[target.failure]!.outputs);
      }
    }
  }

  scan(source: OffsetText): Hit<T>[] {
    const text = source.normalized;
    const matches: Hit<T>[] = [];
    let at = 0;
    for (let index = 0; index < text.length; index++) {
      const key = text[index]!;
      while (at && !this.nodes[at]!.edges.has(key)) {
        at = this.nodes[at]!.failure;
      }
      at = this.nodes[at]!.edges.get(key) ?? 0;
      for (const item of this.nodes[at]!.outputs) {
        const end = index + 1;
        const start = end - item.term.length;
        if (!validBounds(text, start, end, item.term)) {
          continue;
        }
        const span = source.span(start, end);
        matches.push({ ...span, ...item, raw: source.original.slice(span.start, span.end) });
      }
    }
    return matches;
  }
}

export interface Mention extends Span {
  raw: string;
  entities: Entity[];
}
export type Action = Hit<Relation>;

const phrases: Record<Relation, readonly string[]> = {
  open: ['正式开办','投产','启用','开办','开张','opened'],
  move: ['迁入','迁至','搬到','搬迁','relocated'],
  close: ['停办','停产','关闭','closed'],
  rename: ['更名','改名','renamed'],
  merge: ['合并','并入','merged'],
};

export class ExtractLexicon {
  private readonly entities: Lexicon<Entity>;
  private readonly verbs = new Lexicon(Object.entries(phrases).flatMap(([key, values]) =>
    values.map(term => ({ term, value: key as Relation }))));

  constructor(entities: Entity[]) {
    this.entities = new Lexicon(entities.flatMap(entity =>
      [entity.label,...entity.aliases].map(term => ({ term, value: entity }))));
  }

  mentions(text: OffsetText): Mention[] {
    const hits = this.entities.scan(text).sort((a,b) => a.start-b.start || b.end-a.end);
    const matches: Mention[] = [];
    for (const hit of hits) {
      const last = matches.at(-1);
      if (last && last.start === hit.start && last.end === hit.end) {
        if (!last.entities.some(entity => entity.id === hit.value.id)) {
          last.entities.push(hit.value);
        }
      } else if (!last || last.end <= hit.start) {
        matches.push({ start: hit.start,end:hit.end,raw:hit.raw,entities:[hit.value] });
      }
    }
    return matches;
  }

  actions(text: OffsetText): Action[] {
    const hits = this.verbs.scan(text).sort((a,b) => a.start-b.start || b.end-a.end);
    const matches: Action[] = [];
    for (const hit of hits) {
      if (!matches.length || matches.at(-1)!.end <= hit.start) {
        matches.push(hit);
      }
    }
    return matches;
  }
}
