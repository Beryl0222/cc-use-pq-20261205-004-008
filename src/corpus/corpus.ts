import { id, InputError, int, keys, list, obj, one, text, unique } from './validate.js';

export type Access = 'public' | 'internal';
export type Relation = 'open' | 'move' | 'close' | 'rename' | 'merge';
export interface Turn {
  id: string;
  role: 'witness' | 'interviewer';
  text: string;
}
export interface Interview {
  id: string;
  contributor: string;
  recordGroup: string;
  capturedYear: number;
  access: Access;
  turns: Turn[];
}
export interface Entity {
  id: string;
  label: string;
  kind: 'site' | 'organization';
  aliases: string[];
}
export interface Corpus {
  schema: 1;
  archive: string;
  entities: Entity[];
  interviews: Interview[];
  minimumWitnesses: number;
}

function interview(value: unknown): Interview {
  const row = obj(value, '访谈');
  keys(row, ['id','contributor','recordGroup','capturedYear','access','turns'], '访谈');
  const turns = list(row.turns, 1, 80, '段落').map((raw): Turn => {
    const turn = obj(raw, '段落');
    keys(turn, ['id','role','text'], '段落');
    return {
      id: id(turn.id, '段落编号'),
      role: one(turn.role, ['witness','interviewer'] as const, '说话角色'),
      text: text(turn.text, 3000, '转写'),
    };
  });
  unique(turns, turn => turn.id, '段落');
  return {
    id: id(row.id, '访谈编号'),
    contributor: id(row.contributor, '受访人代号'),
    recordGroup: id(row.recordGroup, '原始访谈组'),
    capturedYear: int(row.capturedYear, 1900, 2100, '采集年份'),
    access: one(row.access,['public','internal'] as const,'读者范围'),
    turns,
  };
}

function entity(value: unknown): Entity {
  const row = obj(value, '实体');
  keys(row, ['id','label','kind','aliases'], '实体');
  const label = text(row.label, 80, '规范名');
  const aliases = list(row.aliases,0,24,'别名').map(s => text(s,80,'别名'));
  unique([label,...aliases], alias => alias.normalize('NFKC').toLowerCase(), '实体名称');
  return {
    id: id(row.id,'实体编号'),
    label,
    kind: one(row.kind,['site','organization'] as const,'实体类别'),
    aliases,
  };
}

export function readCorpus(value: unknown): Corpus {
  const row = obj(value, '资料');
  keys(row, ['schema','archive','entities','interviews','minimumWitnesses'], '资料');
  if (row.schema !== 1) {
    throw new InputError('schema', '不支持此资料版本');
  }
  const entities = list(row.entities, 1, 150, '实体').map(entity);
  const interviews = list(row.interviews, 1, 80, '访谈').map(interview);
  unique(entities, value => value.id, '实体');
  unique(interviews, value => value.id, '访谈');
  const total = interviews.reduce((n, item) => n + item.turns.reduce((m, turn) => m + turn.text.length,0),0);
  if (total > 2200000) {
    throw new InputError('corpus_size','转写总长度超出处理范围');
  }
  return {
    schema: 1,
    archive: id(row.archive,'项目名'),
    entities,
    interviews,
    minimumWitnesses: int(row.minimumWitnesses ?? 2,2,6,'最少独立见证数'),
  };
}
