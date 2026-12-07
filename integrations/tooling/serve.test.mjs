/**
 * serve.mjs's ATOMIC_SERVER_IMAGE mode: atomic-server from the published e2e
 * image (`docker run`) instead of a local binary.
 *
 * The bringUp() cases put a fake `docker` first on PATH. It records its argv
 * and, for `run`, answers HTTP on the ATOMIC_PORT it was given, so they
 * exercise the real process wiring (pull, run, readiness, stop) without
 * Docker or an image. That the real image starts and serves a lane is
 * checked by hand. AGENTS.md has the command.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  binaryProblem,
  binaryWarning,
  bindAddress,
  bringUp,
  BUILD_STAMP,
  buildInstructions,
  devServerHost,
  dockerRunArgs,
  IMAGE_STORE,
  imagePinProblem,
  laneServerEnv,
  PLUGIN_ROUTES_ENV,
  serverCheckout,
  serverEnv,
  storeVolume,
} from './serve.mjs';
import { root, SERVER_ENV_RESERVED } from './lanes.mjs';

const ports = { atomicServer: 41001, mockProxy: 41002, devServer: 41003 };
const pin = 'a'.repeat(40);
// The bringUp cases use the real pin, so they don't print the mismatch warning.
const pinnedImage = `ghcr.io/ontola/atomic-server-e2e:${readFileSync(
  join(root, '.atomic-server-ref'),
  'utf8',
).trim()}`;

test("serverCheckout: the variable, else this pin's per-SHA checkout when it exists, else /tmp", () => {
  const home = mkdtempSync(join(tmpdir(), 'atomic-home-'));
  const sha = 'c'.repeat(40);
  const perSha = join(home, '.cache/atomic-plugins/atomic-server', sha);

  try {
    const pick = (env, ref = () => sha) =>
      serverCheckout({ env, home, pin: ref });
    // Set: always wins. Set but empty counts as unset.
    assert.equal(pick({ ATOMIC_SERVER_CHECKOUT: '/x' }), '/x');
    assert.equal(pick({ ATOMIC_SERVER_CHECKOUT: '' }), '/tmp/atomic-server');
    // Unset, no per-SHA checkout yet: the old default.
    assert.equal(pick({}), '/tmp/atomic-server');
    mkdirSync(perSha, { recursive: true });
    assert.equal(pick({}), perSha);
    assert.equal(pick({ ATOMIC_SERVER_CHECKOUT: '' }), perSha);
    // Another pin's checkout is never picked; nor a pin that is not a SHA.
    assert.equal(
      pick({}, () => 'd'.repeat(40)),
      '/tmp/atomic-server',
    );
    assert.equal(
      pick({}, () => 'main'),
      '/tmp/atomic-server',
    );
    assert.equal(
      pick({}, () => {
        throw new Error('no .atomic-server-ref');
      }),
      '/tmp/atomic-server',
    );
    // No HOME: the old default.
    assert.equal(
      serverCheckout({ env: {}, home: undefined, pin: () => sha }),
      '/tmp/atomic-server',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('binaryProblem: a missing binary gets the full build lines, a stale stamp is refused, no stamp is trusted', () => {
  const checkout = mkdtempSync(join(tmpdir(), 'atomic-checkout-'));
  const binary = join(checkout, 'target/e2e/atomic-server');
  const stamp = join(checkout, BUILD_STAMP);
  const head = 'b'.repeat(40);

  try {
    // No binary: how to build it, the WASM bundle included, never cargo alone.
    const missing = binaryProblem({ checkout, head });
    assert.match(missing, /does not exist\. Build it first:/);
    assert.ok(missing.includes(buildInstructions(checkout)));
    assert.match(missing, /wasm-pack build --target web/);
    assert.match(missing, /cargo build --profile e2e/);
    assert.match(missing, /ATOMIC_SERVER_IMAGE/);

    // A binary without a stamp (built by hand) is trusted.
    mkdirSync(join(checkout, 'target/e2e'), { recursive: true });
    writeFileSync(binary, '');
    assert.equal(binaryProblem({ checkout, head }), undefined);

    // A stamp for the checkout's commit passes; another commit is refused.
    writeFileSync(stamp, `${head}\n`);
    assert.equal(binaryProblem({ checkout, head }), undefined);
    writeFileSync(stamp, `${pin}\n`);
    const stale = binaryProblem({ checkout, head });
    assert.match(
      stale,
      /was built from aaaaaaaaaaaa .*, but .* is at bbbbbbbbbbbb: that binary is a stale host/,
    );
    assert.ok(stale.includes(buildInstructions(checkout)));
    assert.ok(stale.includes(`delete ${stamp}`));
    // Without a readable HEAD (not a git checkout) the stamp cannot be judged.
    assert.equal(binaryProblem({ checkout, head: undefined }), undefined);
    assert.equal(binaryProblem({ checkout }), undefined);
    // An empty stamp says nothing.
    writeFileSync(stamp, '\n');
    assert.equal(binaryProblem({ checkout, head }), undefined);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});

test('binaryWarning: only a stampless binary is warned about, with how to stamp it', () => {
  const checkout = mkdtempSync(join(tmpdir(), 'atomic-checkout-'));
  const binary = join(checkout, 'target/e2e/atomic-server');
  const stamp = join(checkout, BUILD_STAMP);
  const head = 'b'.repeat(40);

  try {
    // No binary: binaryProblem's business, not a warning.
    assert.equal(binaryWarning({ checkout, head }), undefined);
    mkdirSync(join(checkout, 'target/e2e'), { recursive: true });
    writeFileSync(binary, '');
    const warning = binaryWarning({ checkout, head });
    assert.match(warning, /has no stamp/);
    assert.match(warning, /the checkout is at bbbbbbbbbbbb/);
    assert.ok(
      warning.includes(`git -C "${checkout}" rev-parse HEAD > "${stamp}"`),
    );
    // Without a readable HEAD it still warns, without naming a commit.
    assert.doesNotMatch(
      binaryWarning({ checkout, head: undefined }),
      /the checkout is at/,
    );
    // Any stamp (judged by binaryProblem): no warning.
    writeFileSync(stamp, `${head}\n`);
    assert.equal(binaryWarning({ checkout, head }), undefined);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});

test('dockerRunArgs publishes the lane port on loopback, same number inside and out', () => {
  const args = dockerRunArgs({
    image: 'ghcr.io/ontola/atomic-server-e2e:abc',
    name: 'atomic-plugins-pets-1',
    ports,
    label: 'pets',
    env: serverEnv(ports, IMAGE_STORE),
  });

  assert.equal(args[0], 'run');
  assert.ok(args.includes('--rm'), 'containers must not pile up');
  assert.ok(args.includes('--init'), 'SIGTERM has to reach atomic-server');
  assert.equal(args[args.indexOf('--publish') + 1], '127.0.0.1:41001:41001');
  assert.equal(
    args[args.indexOf('--volume') + 1],
    `${storeVolume('pets')}:/data`,
  );
  assert.equal(args[args.indexOf('--name') + 1], 'atomic-plugins-pets-1');
  assert.equal(args.at(-1), 'ghcr.io/ontola/atomic-server-e2e:abc');

  const env = args.filter((_, i) => args[i - 1] === '--env');
  assert.ok(env.includes('ATOMIC_PORT=41001'));
  assert.ok(env.includes('ATOMIC_DATA_DIR=/data/data'));
  assert.ok(env.includes('ATOMIC_DOMAIN=localhost'));
});

test('serverEnv is the same for the binary and the image, apart from the store', () => {
  const binary = serverEnv(ports, '/checkout/.lane-store/pets');
  const image = serverEnv(ports, IMAGE_STORE);
  assert.deepEqual(Object.keys(binary), Object.keys(image));

  for (const key of Object.keys(binary))
    if (!/_DIR$/.test(key)) assert.equal(binary[key], image[key], key);
  assert.equal(binary.ATOMIC_CACHE_DIR, '/checkout/.lane-store/pets/cache');
});

test("a lane's serverEnv can set nothing serve.mjs or pluginRoutes owns", () => {
  for (const key of [
    ...Object.keys(serverEnv(ports, IMAGE_STORE)),
    ...PLUGIN_ROUTES_ENV,
  ])
    assert.ok(SERVER_ENV_RESERVED.includes(key), key);
});

test('laneServerEnv fills in the lane ports', () => {
  assert.deepEqual(
    laneServerEnv(
      {
        ATOMIC_A: 'http://127.0.0.1:{mockProxy}/{atomicServer}/{devServer}',
        ATOMIC_B: 'integrations/x/ca.pem',
      },
      ports,
    ),
    {
      ATOMIC_A: 'http://127.0.0.1:41002/41001/41003',
      ATOMIC_B: 'integrations/x/ca.pem',
    },
  );
  assert.deepEqual(laneServerEnv(undefined, ports), {});
});

test('each label gets its own store volume', () => {
  assert.notEqual(storeVolume('pets'), storeVolume('notion'));
});

test('imagePinProblem flags only a full-SHA tag that differs from the pin', () => {
  const image = 'ghcr.io/ontola/atomic-server-e2e';
  assert.equal(imagePinProblem(`${image}:${pin}`, pin), undefined);
  assert.equal(imagePinProblem(`${image}:latest-pin`, pin), undefined);
  assert.match(
    imagePinProblem(`${image}:${'b'.repeat(40)}`, pin),
    /pins a{40}/,
  );
});

const freePort = () =>
  new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

const FAKE_DOCKER = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const http = require('node:http');
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify(args) + '\\n');
if (args[0] === 'image' && args.includes('--format')) {
  process.stdout.write((process.env.FAKE_DOCKER_FEATURES ?? 'wasm-plugins') + '\\n');
  process.exit(0);
}
if (args[0] === 'image') process.exit(process.env.FAKE_DOCKER_HAS_IMAGE === '1' ? 0 : 1);
if (args[0] === 'pull') process.exit(process.env.FAKE_DOCKER_PULL_FAILS === '1' ? 1 : 0);
if (args[0] !== 'run') process.exit(0);
const port = Number(args.find(a => a.startsWith('ATOMIC_PORT=')).split('=')[1]);
const server = http.createServer((_, res) => res.end('fake atomic-server')).listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

async function withFakeDocker(env, run) {
  const dir = mkdtempSync(join(tmpdir(), 'atomic-fake-docker-'));
  const log = join(dir, 'calls.jsonl');
  writeFileSync(log, '');
  writeFileSync(join(dir, 'docker'), FAKE_DOCKER);
  chmodSync(join(dir, 'docker'), 0o755);
  const saved = { ...process.env };
  Object.assign(process.env, env, {
    PATH: `${dir}${delimiter}${process.env.PATH}`,
    FAKE_DOCKER_LOG: log,
  });

  try {
    await run(() =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line)),
    );
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('bringUp pulls a missing image, runs it, waits for it, and stops it', async () => {
  const image = pinnedImage;
  await withFakeDocker({ ATOMIC_SERVER_IMAGE: image }, async calls => {
    const live = {
      atomicServer: await freePort(),
      mockProxy: await freePort(),
      devServer: await freePort(),
    };
    // No platforms: the mock proxy isn't started, which this doesn't test.
    const stop = await bringUp({ ports: live, platforms: [], label: 'test' });

    try {
      const body = await (
        await fetch(`http://localhost:${live.atomicServer}/`)
      ).text();
      assert.equal(body, 'fake atomic-server');
    } finally {
      await stop();
    }

    const log = calls();
    assert.deepEqual(log[0], ['image', 'inspect', image]);
    assert.deepEqual(log[1], ['pull', image]);
    const run = log.find(args => args[0] === 'run');
    assert.ok(run, 'docker run was not called');
    assert.equal(run.at(-1), image);
    assert.equal(
      run[run.indexOf('--publish') + 1],
      `127.0.0.1:${live.atomicServer}:${live.atomicServer}`,
    );
    // The image keeps its own 0.0.0.0 (Dockerfile ENV); the host default
    // must not reach the container.
    assert.ok(!run.some(a => String(a).startsWith('ATOMIC_IP=')));
  });
});

test('bindAddress defaults to loopback and an explicit ATOMIC_IP wins', () => {
  assert.equal(bindAddress({}), '127.0.0.1');
  assert.equal(bindAddress({ ATOMIC_IP: '' }), '127.0.0.1');
  assert.equal(bindAddress({ ATOMIC_IP: '0.0.0.0' }), '0.0.0.0');
  assert.equal(bindAddress({ ATOMIC_IP: '::' }), '::');
});

test('devServerHost is loopback, all interfaces for the image, and an explicit value wins', () => {
  assert.equal(devServerHost({}), '127.0.0.1');
  assert.equal(devServerHost({ ATOMIC_SERVER_IMAGE: pinnedImage }), '0.0.0.0');
  assert.equal(
    devServerHost({ ATOMIC_SERVER_IMAGE: pinnedImage, DEV_SERVER_HOST: '::1' }),
    '::1',
  );
});

test('bringUp does not pull an image that is already present', async () => {
  const image = pinnedImage;
  await withFakeDocker(
    { ATOMIC_SERVER_IMAGE: image, FAKE_DOCKER_HAS_IMAGE: '1' },
    async calls => {
      const live = {
        atomicServer: await freePort(),
        mockProxy: await freePort(),
        devServer: await freePort(),
      };
      const stop = await bringUp({ ports: live, platforms: [], label: 'test' });
      await stop();
      assert.ok(!calls().some(args => args[0] === 'pull'));
    },
  );
});

test('bringUp explains a failed pull instead of timing out', async () => {
  await withFakeDocker(
    {
      ATOMIC_SERVER_IMAGE: 'ghcr.io/ontola/atomic-server-e2e:missing',
      FAKE_DOCKER_PULL_FAILS: '1',
    },
    async calls => {
      await assert.rejects(
        bringUp({ ports, platforms: [], label: 'test' }),
        /could not pull ghcr\.io\/ontola\/atomic-server-e2e:missing/,
      );
      assert.ok(!calls().some(args => args[0] === 'run'));
    },
  );
});
