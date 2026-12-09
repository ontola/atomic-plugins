import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PostgresArchive } from '../postgres/archive.js';
import {
  indexJson,
  type GraphNode,
  type GraphValue,
} from '../postgres/json-graph.js';
import { parseOpenApi, pointerSegments } from '../postgres/openapi-contract.js';
import { PostgresHistoryStore } from './history-store.js';

export type CommentTarget =
  | { kind: 'object'; revision: string; subject: string; pointer?: string }
  | { kind: 'object'; objectId: string }
  | {
      kind: 'diff';
      before: string;
      after: string;
      subject?: string;
      pointer?: string;
    }
  | { kind: 'schema'; document: string; pointer?: string }
  | { kind: 'schema-diff'; before: string; after: string; pointer?: string };

export interface Comment {
  id: string;
  target: CommentTarget;
  author: string;
  message: string;
  createdAt: Date;
}

export type SnapshotObjectComment = Comment & {
  target: Extract<CommentTarget, { kind: 'object'; revision: string }>;
};

function text(value: unknown, name: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    Buffer.byteLength(value) > 8192 ||
    value.includes('\0')
  )
    throw new Error('Invalid comment ' + name);
  return value;
}

function hash(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    throw new Error('Expected a full SHA-256 ' + name);
  return value;
}

export function parseCommentTarget(value: unknown): CommentTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a comment target object');
  const input = value as Record<string, unknown>;
  const pointer =
    input.pointer === undefined || input.pointer === ''
      ? ''
      : text(input.pointer, 'pointer');
  if (pointerSegments(pointer).length > 128)
    throw new Error('Comment pointer is too deep');
  const path = pointer ? { pointer } : {};
  let target: CommentTarget;
  switch (input.kind) {
    case 'object':
      target =
        input.objectId === undefined
          ? {
              kind: 'object',
              revision: hash(input.revision, 'revision'),
              subject: text(input.subject, 'subject'),
              ...path,
            }
          : { kind: 'object', objectId: text(input.objectId, 'object ID') };
      break;
    case 'diff': {
      const subject =
        input.subject === undefined
          ? undefined
          : text(input.subject, 'subject');
      if (pointer && !subject)
        throw new Error('A pointer on a snapshot diff requires a subject');
      target = {
        kind: 'diff',
        before: hash(input.before, 'before revision'),
        after: hash(input.after, 'after revision'),
        ...(subject === undefined ? {} : { subject }),
        ...path,
      };
      break;
    }
    case 'schema':
      target = {
        kind: 'schema',
        document: hash(input.document, 'document hash'),
        ...path,
      };
      break;
    case 'schema-diff':
      target = {
        kind: 'schema-diff',
        before: hash(input.before, 'before document'),
        after: hash(input.after, 'after document'),
        ...path,
      };
      break;
    default:
      throw new Error(
        'Expected object, diff, schema, or schema-diff comment target',
      );
  }
  if (
    Object.keys(input).some(
      (key) =>
        !Object.hasOwn(target, key) &&
        !(
          key === 'pointer' &&
          input.pointer === '' &&
          !Object.hasOwn(target, 'objectId')
        ),
    )
  )
    throw new Error('Unexpected field on comment target');
  return target;
}

function schemaAt(document: Record<string, unknown>, pointer = ''): unknown {
  let value: unknown = document;
  for (const segment of pointerSegments(pointer)) {
    if (
      !value ||
      typeof value !== 'object' ||
      !Object.hasOwn(value, segment) ||
      (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(segment))
    )
      return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

async function snapshotValue(
  history: PostgresHistoryStore,
  root: string | undefined,
  pointer: string | undefined,
): Promise<GraphValue | undefined> {
  if (!root || !pointer) return root ? ['ref', root] : undefined;
  const graph = indexJson(await history.render(root), {
    maxBytes: 16 * 1024 * 1024,
  });
  let value: GraphValue | undefined = ['ref', graph.root];
  for (const segment of pointerSegments(pointer)) {
    if (value?.[0] !== 'ref') return undefined;
    const node = JSON.parse(graph.nodes.get(value[1])!) as GraphNode;
    if (node[2] === 'object')
      value = (node[3] as [string, GraphValue][]).find(
        ([key]) => key === segment,
      )?.[1];
    else if (node[2] === 'array' && /^(0|[1-9][0-9]*)$/.test(segment))
      value = (node[3] as GraphValue[])[Number(segment)];
    else return undefined;
  }
  return value;
}

export class PostgresComments {
  constructor(
    private readonly archive: PostgresArchive,
    private readonly owner: string,
  ) {}

  private async validate(target: CommentTarget): Promise<void> {
    if (target.kind === 'schema' || target.kind === 'schema-diff') {
      const read = async (hash: string): Promise<unknown> =>
        schemaAt(
          parseOpenApi(await this.archive.openApi(this.owner, hash)),
          target.pointer,
        );
      if (target.kind === 'schema') {
        if ((await read(target.document)) === undefined)
          throw new Error('Schema pointer does not exist');
      } else {
        const [before, after] = await Promise.all([
          read(target.before),
          read(target.after),
        ]);
        if (isDeepStrictEqual(before, after))
          throw new Error('No schema change at this pointer');
      }
      return;
    }
    if (target.kind === 'object' && 'objectId' in target) {
      await this.archive.resolveJsonObject(this.owner, target.objectId);
      return;
    }
    const history = new PostgresHistoryStore(this.archive.pool, this.owner, '');
    if (target.kind === 'object') {
      const revision = await history.revision(target.revision);
      if (
        !(await snapshotValue(
          history,
          revision.resources[target.subject],
          target.pointer,
        ))
      )
        throw new Error('Object does not exist at this revision and pointer');
      return;
    }
    const [before, after] = await Promise.all([
      history.revision(target.before),
      history.revision(target.after),
    ]);
    if (before.scope !== after.scope)
      throw new Error(
        'Snapshot diff requires revisions from the same collection history',
      );
    const [oldValue, newValue] =
      target.subject === undefined
        ? [before.resources, after.resources]
        : await Promise.all([
            snapshotValue(
              history,
              before.resources[target.subject],
              target.pointer,
            ),
            snapshotValue(
              history,
              after.resources[target.subject],
              target.pointer,
            ),
          ]);
    if (isDeepStrictEqual(oldValue, newValue))
      throw new Error('No snapshot change at this target');
  }

  async add(
    input: CommentTarget,
    message: string,
    author = this.owner,
  ): Promise<Comment> {
    const target = parseCommentTarget(input);
    text(message, 'message');
    text(author, 'author');
    await this.validate(target);
    const {
      rows: [row],
    } = await this.archive.pool.query<Comment>(
      `INSERT INTO syncables_cache.comments(owner,id,target,author,message)
       VALUES($1,$2,$3,$4,$5) RETURNING id,target,author,message,created_at AS "createdAt"`,
      [this.owner, randomUUID(), target, author, message],
    );
    return row;
  }

  async listForSubjects(
    revision: string,
    subjects: readonly string[],
  ): Promise<SnapshotObjectComment[]> {
    if (!subjects.length) return [];
    const { rows } = await this.archive.pool.query<SnapshotObjectComment>(
      `WITH RECURSIVE ancestry(id, scope) AS (
         SELECT id,scope FROM syncables_cache.snapshot_revisions WHERE owner=$1 AND id=$2
         UNION
         SELECT parent.id,parent.scope FROM ancestry a
         JOIN syncables_cache.snapshot_revisions child ON child.owner=$1 AND child.id=a.id
         JOIN syncables_cache.snapshot_revisions parent ON parent.owner=$1
           AND parent.id=ANY(child.parents) AND parent.scope=a.scope
       )
       SELECT c.id,c.target,c.author,c.message,c.created_at AS "createdAt"
       FROM syncables_cache.comments c JOIN ancestry a ON a.id=c.target->>'revision'
       WHERE c.owner=$1 AND c.target->>'kind'='object' AND c.target->>'subject'=ANY($3::text[])
       ORDER BY c.created_at,c.id`,
      [this.owner, revision, subjects],
    );
    return rows;
  }

  async list(target?: CommentTarget): Promise<Comment[]> {
    const { rows } = await this.archive.pool.query<Comment>(
      `SELECT id,target,author,message,created_at AS "createdAt" FROM syncables_cache.comments
       WHERE owner=$1 AND ($2::jsonb IS NULL OR target=$2::jsonb)
       ORDER BY created_at,id`,
      [this.owner, target === undefined ? null : parseCommentTarget(target)],
    );
    return rows;
  }
}
