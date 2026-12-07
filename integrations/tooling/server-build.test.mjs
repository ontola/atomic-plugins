/**
 * server-build.mjs: where the plugin-routes build lives, what builds it, and
 * the build lock. The build itself (~10 minutes of cargo) is not run here;
 * the plugin-routes lane's e2e tier is what exercises a real one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import {
  BUILD_OUTPUT_PATHS,
  restoreBuildOutputs,
  withBuildLock,
  worktreeSteps,
} from './server-build.mjs';

const sha = 'c'.repeat(40);
const scratch = () => mkdtempSync(join(tmpdir(), 'atomic-routes-build-'));

test('restoreBuildOutputs restores the build outputs HEAD tracks, nothing else', () => {
  const dir = scratch();
  const git = (...args) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

  try {
    const [tracked, untracked] = BUILD_OUTPUT_PATHS;
    git('init', '--quiet');
    mkdirSync(join(dir, dirname(tracked)), { recursive: true });
    writeFileSync(join(dir, tracked), 'committed\n');
    writeFileSync(join(dir, 'other.txt'), 'committed\n');
    git('add', '.');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'x',
    );
    writeFileSync(join(dir, tracked), 'rebuilt\n');
    writeFileSync(join(dir, 'other.txt'), 'edited\n');

    // The second path isn't in this HEAD: skipped, not an error.
    assert.deepEqual(restoreBuildOutputs(dir), [tracked]);
    assert.equal(readFileSync(join(dir, tracked), 'utf8'), 'committed\n');
    assert.equal(existsSync(join(dir, untracked)), false);
    assert.equal(git('status', '--porcelain'), 'M other.txt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing directory gets no worktree; a missing commit is fetched first', () => {
  const dir = scratch();

  try {
    assert.deepEqual(worktreeSteps({ dir, sha, repo: '/r', fetch: true }), []);
    const missing = join(dir, 'missing');
    assert.deepEqual(
      worktreeSteps({ dir: missing, sha, repo: '/r', fetch: false }).map(
        s => s.args,
      ),
      [['-C', '/r', 'worktree', 'add', '--detach', missing, sha]],
    );
    assert.equal(
      worktreeSteps({ dir: missing, sha, repo: '/r', fetch: true })[0].args[2],
      'fetch',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the build lock lets one process build while the other waits for it', async () => {
  const dir = join(scratch(), `${sha}-plugin-routes`);
  const quiet = { pollMs: 10, log: () => {} };
  const order = [];
  let release;
  const first = withBuildLock(
    dir,
    () =>
      new Promise(done => {
        order.push('first builds');
        release = done;
      }),
    quiet,
  );
  // The first holds the lock now; the second waits for it.
  await new Promise(done => setTimeout(done, 20));
  const second = withBuildLock(dir, () => order.push('second builds'), quiet);
  await new Promise(done => setTimeout(done, 50));
  assert.ok(existsSync(`${dir}.lock`));
  release();

  assert.equal(await first, true);
  assert.equal(await second, false, 'the waiter must not build again');
  assert.deepEqual(order, ['first builds']);
  assert.ok(!existsSync(`${dir}.lock`), 'the lock is released');
  rmSync(join(dir, '..'), { recursive: true, force: true });
});

test('a lock left by a process that is gone is removed', async () => {
  const dir = join(scratch(), `${sha}-plugin-routes`);
  mkdirSync(`${dir}.lock`, { recursive: true });
  // A pid far above any real one on this host.
  writeFileSync(
    join(`${dir}.lock`, 'owner.json'),
    JSON.stringify({ pid: 2 ** 30, host: hostname() }),
  );
  const logs = [];

  assert.equal(
    await withBuildLock(dir, () => {}, { pollMs: 10, log: m => logs.push(m) }),
    true,
  );
  assert.match(logs[0], /removing stale build lock/);
  rmSync(join(dir, '..'), { recursive: true, force: true });
});
