import { InputError } from './corpus/validate.js';
import { readCorpus } from './corpus/corpus.js';
import { revise } from './corpus/revision.js';
import { sha,id } from './corpus/validate.js';
import { dossier } from './chronicle/dossier.js';
import { provenance } from './chronicle/provenance.js';
import { preview } from './desk/preview.js';
import { concordance } from './nlp/concordance.js';
import { extract } from './nlp/extract.js';
import { coverage } from './nlp/coverage.js';
import { search } from './nlp/search.js';
import { events } from './chronicle/events.js';
import { readDecisions } from './desk/decision.js';
import { buildEdition,readRequest } from './desk/edition.js';
import { worklist } from './desk/worklist.js';
import { compareCorpora } from './desk/compare.js';
import { Journal,readChange } from './desk/journal.js';
import { BranchWorkspace,readCorrectionRequest } from './desk/branch.js';
import { issue,verify } from './export/edition-pack.js';
import { load } from './export/io.js';

const help=[
  '用法',
  '  node dist/cli.js analyze CORPUS.json',
  '  node dist/cli.js coverage CORPUS.json',
  '  node dist/cli.js dossier CORPUS.json FILTER.json',
  '  node dist/cli.js provenance CORPUS.json FILTER.json',
  '  node dist/cli.js preview CORPUS.json JOURNAL EDITION.json',
  '  node dist/cli.js concordance CORPUS.json FILTER.json',
  '  node dist/cli.js fingerprint CORPUS.json',
  '  node dist/cli.js revise CORPUS.json REQUEST.json',
  '  node dist/cli.js search CORPUS.json QUERY.json',
  '  node dist/cli.js worklist CORPUS.json JOURNAL FILTER.json',
  '  node dist/cli.js decision CORPUS.json JOURNAL REQUEST.json',
  '  node dist/cli.js status CORPUS.json JOURNAL',
  '  node dist/cli.js compare BEFORE.json AFTER.json JOURNAL',
  '  node dist/cli.js issue CORPUS.json JOURNAL EDITION.json OUTPUT',
  '  node dist/cli.js verify OUTPUT [SHA256]',
  '  node dist/cli.js workspace-init WORKSPACE CORPUS.json',
  '  node dist/cli.js branch-open WORKSPACE BRANCH [FROM]',
  '  node dist/cli.js branch-correct WORKSPACE BRANCH REQUEST.json',
  '  node dist/cli.js branch-decision WORKSPACE BRANCH REQUEST.json',
  '  node dist/cli.js branch-merge WORKSPACE TARGET SOURCE REQUEST',
  '  node dist/cli.js branch-status WORKSPACE',
  '  node dist/cli.js branch-explain WORKSPACE BRANCH QUERY.json',
].join('\n');

function run(args: string[]): unknown {
  const [command,first,second,third,fourth]=args;
  if (command==='verify' && (args.length===2 || args.length===3)) {
    return verify(first!,second);
  }
  const sizes={analyze:2,coverage:2,dossier:3,provenance:3,preview:4,concordance:3,fingerprint:2,revise:3,search:3,worklist:4,decision:4,status:3,compare:4,issue:5,
    'workspace-init':3,'branch-open':null,'branch-correct':4,'branch-decision':4,'branch-merge':5,'branch-status':2,'branch-explain':4} as const;
  const op=command as keyof typeof sizes;
  if (!Object.hasOwn(sizes,op) || (sizes[op]!==null && args.length!==sizes[op])
      || (op==='branch-open' && (args.length<3 || args.length>4))) {
    throw new InputError('usage',help);
  }
  if (op==='workspace-init') {
    return BranchWorkspace.initialize(first!,readCorpus(load(second!)));
  }
  if (op==='branch-status') {
    return new BranchWorkspace(first!).status();
  }
  if (op==='branch-open') {
    return new BranchWorkspace(first!).open(second!,args[3]);
  }
  if (op==='branch-correct') {
    return new BranchWorkspace(first!).correct(second!,readCorrectionRequest(load(third!)));
  }
  if (op==='branch-decision') {
    const workspace=new BranchWorkspace(first!);
    const journal=workspace.journal(second!);
    return journal.commit(readChange(load(third!)));
  }
  if (op==='branch-merge') {
    return new BranchWorkspace(first!).merge(second!,third!,id(fourth!,'请求编号'));
  }
  if (op==='branch-explain') {
    return new BranchWorkspace(first!).explain(second!,load(third!));
  }
  const corpus=readCorpus(load(first!));
  switch (op) {
    case 'analyze': {
      const parsed=extract(corpus);
      return {archive:corpus.archive,events:events(corpus,parsed),issues:parsed.issues};
    }
    case 'fingerprint':
      return {archive:corpus.archive,sha256:sha(corpus)};
    case 'revise':
      return revise(corpus,load(second!));
    case 'provenance':
      return provenance(corpus,load(second!));
    case 'preview':
      return preview(corpus,new Journal(second!,corpus).load().decisions,readRequest(load(third!),corpus));
    case 'dossier':
      return dossier(corpus,load(second!));
    case 'concordance':
      return concordance(corpus,load(second!));
    case 'coverage':
      return coverage(corpus);
    case 'search':
      return search(corpus,load(second!));
    case 'status':
      return new Journal(second!,corpus).status();
    case 'decision':
      return new Journal(second!,corpus).commit(readChange(load(third!)));
    case 'worklist':
      return worklist(corpus,new Journal(second!,corpus).load().decisions,load(third!));
    case 'compare': {
      const after=readCorpus(load(second!));
      if (after.archive!==corpus.archive) {
        throw new InputError('archive','只能比较同一项目的两份语料');
      }
      return compareCorpora(corpus,after,new Journal(third!,corpus).load().decisions);
    }
    case 'issue': {
      const journal=new Journal(second!,corpus);
      const editing=journal.load();
      const request=readRequest(load(third!),corpus);
      const items=events(corpus,extract(corpus));
      const edition=buildEdition(corpus,items,readDecisions(editing.decisions),request);
      if (journal.load().generation!==editing.generation) {
        throw new InputError('stale','交付准备期间编辑代次已变化');
      }
      return issue(corpus,edition,fourth!);
    }
  }
}
const args=process.argv.slice(2);
try {
  if (args.length===1 && args[0]==='--help') {
    process.stdout.write(help+'\n');
  } else {
    process.stdout.write(JSON.stringify(run(args),null,2)+'\n');
  }
} catch (error) {
  const code=error instanceof InputError ? error.code : 'io';
  process.stderr.write(JSON.stringify({code,message:error instanceof Error ? error.message : String(error)})+'\n');
  process.exitCode=2;
}
