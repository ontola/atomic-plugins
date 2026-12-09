import { randomUUID } from 'node:crypto';
import {
  proxyReadTransport,
  proxyRequest,
  type Session,
  type Connection,
} from './auth.js';
import {
  PostgresArchive,
  createCachingTransport,
  createReplayTransport,
} from '../postgres/index.js';

export function localArchive(): PostgresArchive {
  const url = process.env.SYNCABLES_DATABASE_URL;
  if (!url)
    throw new Error(
      'Set SYNCABLES_DATABASE_URL to the separate local PostgreSQL database',
    );
  return new PostgresArchive(url);
}

export async function cacheCommand(
  command: string,
  options: {
    owner: string | undefined;
    runId: string | undefined;
    url: string | undefined;
    sha256: string | undefined;
    sequence: string | undefined;
    pointer: string | undefined;
    subject: string | undefined;
    target: string | undefined;
    message: string | undefined;
    author: string | undefined;
  },
): Promise<void> {
  if (
    ![
      'init',
      'runs',
      'replay',
      'stats',
      'openapi',
      'object',
      'comment',
      'comments',
    ].includes(command)
  )
    throw new Error('Select a cache command with syncables --help');
  const { owner, runId, url, sha256, sequence, pointer, subject } = options;
  const archive = localArchive();
  try {
    await archive.initialize();
    if (command === 'init') {
      process.stdout.write(
        'Local PostgreSQL archive initialized (schema v1).\n',
      );
      return;
    }
    if (!owner)
      throw new Error('Supply --owner for local archive inspection/replay');
    if (command === 'stats') {
      process.stdout.write(
        JSON.stringify(await archive.stats(owner), null, 2) + '\n',
      );
      return;
    }
    if (command === 'runs') {
      process.stdout.write(
        JSON.stringify(await archive.runs(owner), null, 2) + '\n',
      );
      return;
    }
    if (command === 'comment' || command === 'comments') {
      const { PostgresComments, parseCommentTarget } = await import(
        '../daemon/comments.js'
      );
      const comments = new PostgresComments(archive, owner);
      const target =
        options.target === undefined
          ? undefined
          : parseCommentTarget(JSON.parse(options.target) as unknown);
      if (command === 'comment' && (!target || options.message === undefined))
        throw new Error('Supply --target and --message for the comment');
      const result =
        command === 'comment'
          ? await comments.add(target!, options.message!, options.author)
          : await comments.list(target);
      process.stdout.write(JSON.stringify(result) + '\n');
      return;
    }
    if (command === 'openapi') {
      if (url) {
        const hash = await archive.fetchOpenApi(owner, url, sha256);
        process.stdout.write(JSON.stringify({ hash }) + '\n');
      } else {
        if (!sha256)
          throw new Error(
            'Supply --url to fetch or --sha256 to read an archived OpenAPI document',
          );
        process.stdout.write(await archive.openApi(owner, sha256));
      }
      return;
    }
    if (command === 'object') {
      if (
        !subject &&
        (!runId ||
          sequence === undefined ||
          !/^(0|[1-9][0-9]*)$/.test(sequence) ||
          !Number.isSafeInteger(Number(sequence)))
      )
        throw new Error(
          'Supply --subject or --run and a zero-based --sequence',
        );
      if (subject && (runId || sequence !== undefined || pointer !== undefined))
        throw new Error(
          'Select the object by ID or by run, sequence and pointer',
        );
      const { json, ...metadata } = subject
        ? await archive.resolveJsonObject(owner, subject)
        : await archive.jsonObject(owner, runId!, Number(sequence), pointer);
      process.stdout.write(
        JSON.stringify(metadata).slice(0, -1) + ',"value":' + json + '}\n',
      );
      return;
    }
    if (command !== 'replay' || !runId)
      throw new Error(
        'Use cache init, cache runs --owner ID, or cache replay --owner ID --run ID',
      );
    const run = await archive.run(owner, runId);
    const replay = await createReplayTransport({ archive, owner, run: runId });
    for (let sequence = 0; sequence < run.next_sequence; sequence++) {
      const stored = await archive.recorded(owner, runId, sequence);
      const response = await replay({
        url: new URL(stored.request.url),
        method: stored.request.method,
        headers: stored.request.headers,
        purpose: 'item',
      });
      process.stdout.write(
        JSON.stringify({
          sequence,
          url: stored.request.url,
          recordedOrigin: stored.origin,
          status: response.status,
          bytes: Buffer.byteLength(response.body, 'utf8'),
          replay: true,
        }) + '\n',
      );
    }
  } finally {
    await archive.close();
  }
}

export async function archivedProbe(options: {
  session: Session;
  connection: Connection;
  owner: string;
  path: string;
  repeat: number;
  maxAgeMs: number;
}): Promise<void> {
  const archive = localArchive();
  let run: string | undefined;
  const scope = {
    owner: options.owner,
    connection: options.connection.connection_id,
    authorizationContext: randomUUID(),
  };
  try {
    await archive.initialize();
    run = await archive.createRun(scope, 'CLI read-only API test');
    const transport = createCachingTransport({
      archive,
      scope,
      run,
      mode: 'cache',
      maxAgeMs: options.maxAgeMs,
      upstream: proxyReadTransport(options.session, options.connection),
      onResponse: ({ origin, response }) => {
        process.stdout.write(
          JSON.stringify({
            run,
            owner: scope.owner,
            origin,
            status: response.status,
            bytes: Buffer.byteLength(response.body, 'utf8'),
          }) + '\n',
        );
      },
    });
    const request = proxyRequest(
      options.session,
      options.connection,
      options.path,
    );
    for (let index = 0; index < options.repeat; index++) {
      const response = await transport(request);
      if (response.status < 200 || response.status >= 300)
        throw new Error(`API read refused (HTTP ${response.status})`);
    }
    await archive.finishRun(scope.owner, run);
    process.stdout.write(
      JSON.stringify({
        archiveRun: run,
        owner: scope.owner,
        state: 'complete',
      }) + '\n',
    );
  } catch (error) {
    if (run) await archive.finishRun(scope.owner, run, false).catch(() => {});
    throw error;
  } finally {
    await archive.close();
  }
}
