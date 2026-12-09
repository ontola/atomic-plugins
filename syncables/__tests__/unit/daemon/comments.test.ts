import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { PostgresArchive } from '../../../src/postgres/archive.js';
import { createCachingTransport } from '../../../src/postgres/transport.js';
import {
  PostgresComments,
  type CommentTarget,
} from '../../../src/daemon/comments.js';
import { PostgresHistoryStore } from '../../../src/daemon/history-store.js';

const database = process.env.SYNCABLES_TEST_DATABASE_URL;

it.skipIf(!database)(
  'validates and retrieves comment targets without changing their source history',
  async () => {
    const owner = 'comments-test-' + randomUUID();
    const archive = new PostgresArchive(database!);
    const history = new PostgresHistoryStore(archive.pool, owner, '');
    const comments = new PostgresComments(archive, owner);
    try {
      await archive.initialize();
      await history.initialize();
      const subject = 'urn:example:note';
      const field = 'urn:example:value';
      const pointer = '/' + field;
      const scope = 'comment test collection';
      const commit = (value: string, parent?: string): Promise<string> =>
        history.commit(
          {
            scope,
            context: { owner },
            resources: new Map([
              [subject, `{"@id":"${subject}","${field}":${value}}`],
            ]),
          },
          parent,
        );
      const before = await commit('9007199254740992');
      const after = await commit('9007199254740993', before);
      const contract = (description: string): string =>
        JSON.stringify({
          openapi: '3.1.0',
          paths: {},
          components: { schemas: { Note: { type: 'object', description } } },
        });
      const oldDocument = await archive.storeOpenApi(
        owner,
        contract('Old description'),
        { source: 'test:old' },
      );
      const document = await archive.storeOpenApi(
        owner,
        contract('New description'),
        { source: 'test:new' },
      );
      const auth = { owner, connection: 'notes', authorizationContext: 'test' };
      const run = await archive.createRun(auth, 'fetch test note');
      const transport = createCachingTransport({
        archive,
        scope: auth,
        run,
        upstream: async () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '{"note":{"id":"one"}}',
        }),
      });
      await transport({
        url: new URL('https://example.invalid/notes'),
        method: 'GET',
        headers: {},
        purpose: 'item',
      });
      await archive.finishRun(owner, run);
      const occurrence = await archive.jsonObject(owner, run, 0, '/note');

      const targets: CommentTarget[] = [
        { kind: 'object', revision: after, subject },
        { kind: 'object', objectId: occurrence.id },
        { kind: 'diff', before, after, subject, pointer },
        { kind: 'schema', document, pointer: '/components/schemas/Note' },
        {
          kind: 'schema-diff',
          before: oldDocument,
          after: document,
          pointer: '/components/schemas/Note/description',
        },
      ];
      for (const target of targets) {
        const saved = await comments.add(target, 'Test comment');
        expect(saved.target).toEqual(target);
        expect(saved.author).toBe(owner);
        expect(await comments.list(target)).toEqual([saved]);
      }
      expect(await comments.list()).toHaveLength(5);
      expect(
        await new PostgresComments(archive, owner + '-other').list(),
      ).toEqual([]);
      await expect(
        comments.add(
          { kind: 'diff', before, after, subject, pointer: '/@id' },
          'No change',
        ),
      ).rejects.toThrow('No snapshot change');
      await expect(
        comments.add(
          {
            kind: 'schema-diff',
            before: oldDocument,
            after: document,
            pointer: '/paths',
          },
          'No change',
        ),
      ).rejects.toThrow('No schema change');
      await expect(
        comments.add(
          { kind: 'object', revision: after, subject: 'urn:example:missing' },
          'No object',
        ),
      ).rejects.toThrow('does not exist');
      expect(await history.head(scope)).toBe(after);
      expect(await history.history(scope)).toEqual([after, before]);

      const latest = await commit('9007199254740994', after);
      expect(await comments.listForSubjects(latest, [subject])).toEqual(
        await comments.list({ kind: 'object', revision: after, subject }),
      );
      expect(await comments.listForSubjects(before, [subject])).toEqual([]);
      expect(
        await comments.listForSubjects(latest, ['urn:example:other']),
      ).toEqual([]);
    } finally {
      for (const table of [
        'comments',
        'snapshot_members',
        'snapshot_refs',
        'snapshot_revisions',
        'heads',
        'leases',
        'attempts',
        'runs',
        'openapi_observations',
        'openapi_documents',
        'payloads',
        'json_nodes',
      ])
        await archive.pool.query(
          `DELETE FROM syncables_cache.${table} WHERE owner=$1`,
          [owner],
        );
      await archive.close();
    }
  },
);
