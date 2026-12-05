import type { Claim } from '../nlp/extract.js';

export interface WitnessSet {
  groups: string[][];
  size: number;
}

export function independent(claims: readonly Claim[]): WitnessSet {
  const roots = claims.map((_, i) => i);
  const owners = new Map<string,number>();
  const root = (i: number): number => {
    let at = i;
    while (roots[at] !== at) {
      at = roots[at]!;
    }
    while (i !== at) {
      const next = roots[i]!;
      roots[i] = at;
      i = next;
    }
    return at;
  };
  for (const [index,claim] of claims.entries()) {
    const keys = ['w:' + claim.source.contributor, 'r:' + claim.source.recordGroup];
    for (const key of keys) {
      const earlier = owners.get(key);
      if (earlier !== undefined) {
        roots[root(index)] = root(earlier);
      } else {
        owners.set(key,index);
      }
    }
  }
  const classes = new Map<number,string[]>();
  for (const [i,claim] of claims.entries()) {
    const key = root(i);
    const group = classes.get(key) ?? [];
    group.push(claim.id);
    classes.set(key,group);
  }
  const groups = [...classes.values()].map(group => group.sort()).sort((a,b) => a[0]!.localeCompare(b[0]!, 'en'));
  return { groups,size:groups.length };
}
