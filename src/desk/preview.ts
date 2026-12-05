import type { Corpus } from '../corpus/corpus.js';
import { events, publicEvent } from '../chronicle/events.js';
import { extract } from '../nlp/extract.js';
import { buildEdition, type Request } from './edition.js';
import { inspectDecisions, type Decision } from './decision.js';

export interface Preview {
  scope: Request['audience'];
  included: string[];
  omitted: { event:string; code:string }[];
  visible: number;
  issueCount: number;
  staleDecisions: string[];
  canIssue: boolean;
  empty: boolean;
}

export function preview(corpus: Corpus, decisions: Decision[], options: Request): Preview {
  const extraction=extract(corpus);
  const discovered=events(corpus,extraction);
  const approved=inspectDecisions(discovered,decisions);
  const result=buildEdition(corpus,discovered,decisions,{...options,kind:'eligible'},true);
  const selected=new Set(options.subjects);
  const visible=discovered.filter(event=>
    (!selected.size || selected.has(event.subject))
      && (options.audience==='internal' || publicEvent(event,corpus.minimumWitnesses)));
  const allowed=new Set(visible.map(event=>event.id));
  const issueCount=extraction.issues.filter(issue=>
    (options.audience==='internal' || issue.source.access==='public')
      && (!selected.size || issue.options.some(entity=>selected.has(entity)))).length;
  return {
    scope:options.audience,included:result.items.map(item=>item.event),
    omitted:result.omitted,visible:visible.length,issueCount,
    staleDecisions:approved.filter(item=>item.state==='stale' && allowed.has(item.decision.event))
      .map(item=>item.decision.event),
    canIssue:result.items.length>0 && (options.kind==='eligible' || result.omitted.length===0),
    empty:result.items.length===0,
  };
}
