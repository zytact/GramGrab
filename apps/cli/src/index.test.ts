import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Effect, Schema } from 'effect';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import {
  Accepted,
  CommandFailure,
  Completed,
  OperationFailure,
  Rejected,
  TransportFailure,
  UNATTENDED_DISCLOSURE,
  UnattendedDisclosure,
  WatchLifecycleResult,
  WatchCheckResult,
  WatchCheckProgress,
  KindCheckFailed,
  KindBaselineRecorded,
  CommandResult,
  type EventPayload,
  decodeClientMessage,
  decodeJsonFrame,
  encodeJsonFrame,
  Event,
  FrameDecoder,
  HumanItemNumber,
  OperationId,
  PROTOCOL_VERSION,
  Progress,
  Request,
  Status,
  StatusResult,
} from '@gramgrab/protocol';
import packageJson from '../../../package.json';
import { versionSkewHint } from './update.ts';
import { createProgressPrinter, HELP, parseCliArguments, request } from './index.ts';
import { WATCH_SUBCOMMANDS } from './watch.ts';

const PROCESS_TIMEOUT_MS = 25_000;
const SPAWNS_CLI = { timeout: 30_000 };

interface NodeProcessResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runNode(
  arguments_: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): Promise<NodeProcessResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, arguments_, { env, timeout: PROCESS_TIMEOUT_MS });
    const stdout = child.stdout;
    const stderr = child.stderr;
    if (!stdout || !stderr) {
      reject(new Error('Node process did not expose output streams.'));
      return;
    }
    let stdoutText = '';
    let stderrText = '';
    stdout.on('data', chunk => (stdoutText += chunk.toString()));
    stderr.on('data', chunk => (stderrText += chunk.toString()));
    child.once('error', reject);
    child.once('close', code => resolveResult({ code, stdout: stdoutText, stderr: stderrText }));
  });
}

const SOURCE_LAUNCHER = resolve('apps/cli/bin/gramgrab.mjs');

const temporaryDirectories: string[] = [];
let bundledCli: string;

beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gramgrab-bundle-'));
  temporaryDirectories.push(directory);
  const packed = await runNode([
    resolve('node_modules/vite-plus/bin/vp'),
    'pack',
    '--no-clean',
    '--out-dir',
    directory,
  ]);
  if (packed.code !== 0) throw new Error(`vp pack failed: ${packed.stdout}${packed.stderr}`);
  bundledCli = join(directory, 'gramgrab.mjs');
}, SPAWNS_CLI.timeout);

afterAll(async () => {
  await Promise.all(
    temporaryDirectories.map(directory => rm(directory, { recursive: true, force: true }))
  );
});

function runCliProcess(
  arguments_: readonly string[],
  endpoint?: string
): Promise<NodeProcessResult> {
  return runNode(
    [bundledCli, ...arguments_],
    endpoint ? { ...process.env, GRAMGRAB_IPC_PATH: endpoint } : process.env
  );
}

async function testEndpoint(): Promise<string> {
  if (process.platform === 'win32') return String.raw`\\.\pipe\gramgrab-cli-${crypto.randomUUID()}`;
  const directory = await mkdtemp(join(tmpdir(), 'gramgrab-cli-'));
  temporaryDirectories.push(directory);
  return join(directory, 'gramgrab.sock');
}

async function disconnectingServer(endpoint: string, accept: boolean) {
  const server = createServer(socket => {
    const decoder = new FrameDecoder();
    socket.on('data', chunk => {
      if (typeof chunk === 'string') return;
      const frame = decoder.push(chunk)[0];
      if (!frame) return;
      const incoming = Effect.runSync(Schema.decodeUnknown(Request)(decodeJsonFrame(frame)));
      if (accept) {
        socket.write(
          encodeJsonFrame(
            Schema.encodeSync(Event)(
              Event.make({
                version: PROTOCOL_VERSION,
                requestId: incoming.requestId,
                event: Accepted.make({}),
              })
            )
          )
        );
      }
      socket.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  });
  return server;
}

describe('CLI capability grammar', () => {
  it('parses inspect and JSON mode', () => {
    const parsed = parseCliArguments(['inspect', 'https://www.instagram.com/p/example/', '--json']);
    expect(parsed.json).toBe(true);
    expect(parsed.command).toMatchObject({
      _tag: 'Inspect',
      sourceUrl: 'https://www.instagram.com/p/example/',
    });
  });

  it('resolves a valid bare username to its Stories', () => {
    const parsed = parseCliArguments(['inspect', 'test_user']);
    expect(parsed.command).toMatchObject({
      _tag: 'Inspect',
      sourceUrl: 'https://www.instagram.com/stories/test_user/',
    });
  });

  it.each([
    '@instagram',
    'instagram/user',
    'instagram.com/stories/instagram',
    'not-an-instagram-url',
  ])('rejects invalid source shorthand %s', source => {
    expect(() => parseCliArguments(['inspect', source])).toThrow(
      'expected an Instagram URL or bare username'
    );
  });

  it.each(['https://web.whatsapp.com/status', 'http://web.whatsapp.com/anything/else'])(
    'rejects WhatsApp Status URLs at the CLI boundary: %s',
    source => {
      expect(() => parseCliArguments(['inspect', source])).toThrow(
        'WhatsApp Status downloads are only available in the browser extension.'
      );
    }
  );

  it.each([
    'https://wa.me/12345',
    'https://whatsapp.com/',
    'wa.me',
    'whatsapp.com',
    'web.whatsapp.com',
  ])('keeps WhatsApp marketing links on generic source validation: %s', source => {
    expect(() => parseCliArguments(['inspect', source])).toThrow(
      'Invalid SOURCE: expected an Instagram URL or bare username'
    );
  });

  it('reports a missing source when an option occupies its position', () => {
    expect(() => parseCliArguments(['inspect', '--json'])).toThrow('Missing inspect SOURCE.');
  });

  it('parses Instant inspection without a Source', () => {
    expect(parseCliArguments(['instants', 'inspect', '--json'])).toMatchObject({
      json: true,
      command: { _tag: 'InstantsInspect' },
    });
  });

  it('rejects Source arguments for Instant commands', () => {
    expect(() => parseCliArguments(['instants', 'inspect', 'username'])).toThrow(
      'does not accept a Source argument'
    );
    expect(() => parseCliArguments(['instants', 'export', 'username'])).toThrow(
      'does not accept a Source argument'
    );
  });

  it('defaults Instant export to every freshly inspected item', () => {
    expect(parseCliArguments(['instants', 'export'])).toMatchObject({
      command: { _tag: 'InstantsInspect' },
      expandAll: { origin: 'instants', mode: { _tag: 'DirectExport' } },
    });
  });

  it('parses repeated Instant export selections and existing modes', () => {
    const parsed = parseCliArguments([
      'instants',
      'export',
      '--item',
      '1',
      '--mode',
      'direct',
      '--item',
      '2',
      '--mode',
      'silent',
      '--reencode',
      'allow',
    ]);
    expect(parsed.command).toMatchObject({
      _tag: 'InstantsExport',
      operations: [
        { itemNumber: 1, mode: { _tag: 'DirectExport' } },
        { itemNumber: 2, mode: { _tag: 'SilentExport', reencode: 'allow' } },
      ],
    });
  });

  it.each([
    ['direct', [], 'DirectExport'],
    ['frame', ['--at', '7'], 'FrameExport'],
    ['silent', ['--reencode', 'allow'], 'SilentExport'],
  ])('parses the %s export mode', (mode, options, expectedTag) => {
    const parsed = parseCliArguments([
      'export',
      'https://www.instagram.com/p/example/',
      '--item',
      '2',
      '--mode',
      mode,
      ...options,
    ]);
    expect(parsed.command._tag).toBe('Export');
    if (parsed.command._tag !== 'Export') return;
    expect(parsed.command.operations[0]).toMatchObject({
      itemNumber: 2,
      mode: { _tag: expectedTag },
    });
  });

  it('defers an export without items for fresh all-item expansion', () => {
    const parsed = parseCliArguments(['export', 'https://www.instagram.com/p/example/']);
    expect(parsed.command._tag).toBe('Inspect');
    expect(parsed.expandAll).toMatchObject({
      sourceUrl: 'https://www.instagram.com/p/example/',
      mode: { _tag: 'DirectExport' },
    });
  });

  it('exports Stories from a bare username', () => {
    const parsed = parseCliArguments(['export', 'instagram']);
    expect(parsed.expandAll).toMatchObject({
      sourceUrl: 'https://www.instagram.com/stories/instagram/',
    });
  });

  it('defaults frame export to five seconds', () => {
    const parsed = parseCliArguments([
      'export',
      'https://www.instagram.com/p/example/',
      '--mode',
      'frame',
    ]);
    expect(parsed.expandAll?.mode).toMatchObject({
      _tag: 'FrameExport',
      timestampSeconds: 5,
    });
  });

  it('defaults an item export to direct mode', () => {
    const parsed = parseCliArguments([
      'export',
      'https://www.instagram.com/p/example/',
      '--item',
      '1',
    ]);
    expect(parsed.command).toMatchObject({
      _tag: 'Export',
      operations: [{ itemNumber: 1, mode: { _tag: 'DirectExport' } }],
    });
  });

  it.each([
    [['history', 'list'], 'HistoryList'],
    [['history', 'remove', 'one', 'two'], 'HistoryRemove'],
    [['history', 'clear'], 'HistoryClear'],
    [['history', 'redownload', 'one'], 'HistoryRedownload'],
    [['debug', 'get'], 'DebugGet'],
    [['debug', 'export'], 'DebugExport'],
  ])('parses %s', (arguments_, expectedTag) => {
    expect(parseCliArguments(arguments_).command._tag).toBe(expectedTag);
  });

  it('rejects invalid human item numbers', () => {
    expect(() =>
      parseCliArguments([
        'export',
        'https://www.instagram.com/p/example/',
        '--item',
        '0',
        '--mode',
        'direct',
      ])
    ).toThrow();
  });

  it('requires an explicit silent re-encode policy', () => {
    expect(() =>
      parseCliArguments([
        'export',
        'https://www.instagram.com/p/example/',
        '--item',
        '1',
        '--mode',
        'silent',
      ])
    ).toThrow('Missing --reencode');
  });

  it('parses repeated item operations as a mixed batch', () => {
    const parsed = parseCliArguments([
      'export',
      'https://www.instagram.com/p/example/',
      '--item',
      '1',
      '--mode',
      'direct',
      '--item',
      '3',
      '--mode',
      'frame',
      '--at',
      '8',
    ]);
    expect(parsed.command._tag).toBe('Export');
    if (parsed.command._tag !== 'Export') return;
    expect(parsed.command.operations).toMatchObject([
      { itemNumber: 1, mode: { _tag: 'DirectExport' } },
      { itemNumber: 3, mode: { _tag: 'FrameExport', timestampSeconds: 8 } },
    ]);
  });
});

/** An extension stand-in that answers each request with `answer`'s terminal event. */
async function answeringServer(
  endpoint: string,
  answer: (request: Request) => EventPayload | readonly EventPayload[]
): Promise<{ readonly requests: Request[]; readonly close: () => Promise<void> }> {
  const requests: Request[] = [];
  const server = createServer(socket => {
    const decoder = new FrameDecoder();
    socket.on('data', chunk => {
      if (typeof chunk === 'string') return;
      for (const frame of decoder.push(chunk)) {
        const incoming = Schema.decodeUnknownSync(Request)(decodeJsonFrame(frame));
        requests.push(incoming);
        const events = answer(incoming);
        for (const event of [Accepted.make({}), ...(Array.isArray(events) ? events : [events])])
          socket.write(
            encodeJsonFrame(
              Schema.encodeSync(Event)(
                Event.make({ version: PROTOCOL_VERSION, requestId: incoming.requestId, event })
              )
            )
          );
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  });
  return {
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      ),
  };
}

describe('CLI watch grammar', () => {
  const command = (...arguments_: string[]) => parseCliArguments(['watch', ...arguments_]).command;

  it('reads all-digit selectors as account IDs unless a flag forces the reading', () => {
    expect(command('show', '12345')).toMatchObject({
      watch: { _tag: 'AccountIdSelector', accountId: '12345' },
    });
    expect(command('show', '12345', '--username')).toMatchObject({
      watch: { _tag: 'UsernameSelector', username: '12345' },
    });
    expect(command('show', '@someone')).toMatchObject({
      watch: { _tag: 'UsernameSelector', username: 'someone' },
    });
    expect(() => command('show', 'someone', '--account-id')).toThrow('Invalid WATCH');
  });

  it('reads a Watch ID as that Watch and moves only by Watch ID', () => {
    const watchId = '6f1b2a9e-7c3d-4b8a-9e1f-2a3b4c5d6e7f';
    expect(command('delete', watchId)).toMatchObject({
      watches: [{ _tag: 'WatchIdSelector', watchId }],
    });
    expect(command('move', watchId, '--json')).toMatchObject({
      _tag: 'WatchMove',
      watches: [{ watchId }],
    });
    expect(() => command('move', 'instagram')).toThrow('Invalid WATCH_ID');
    expect(() => command('move')).toThrow('needs at least one WATCH_ID');
  });

  it('builds add, set, and multi-Watch lifecycle commands', () => {
    expect(
      command('add', 'someone', '--kinds', 'posts,stories', '--actions', 'collect', '--json')
    ).toMatchObject({
      _tag: 'WatchAdd',
      target: 'someone',
      kinds: ['posts', 'stories'],
      actions: ['collect'],
      acceptUnattended: false,
    });
    expect(command('set', 'someone', '--actions', 'notify,download')).toMatchObject({
      _tag: 'WatchSet',
      actions: ['notify', 'download'],
    });
    expect(command('delete', 'one', '222')).toMatchObject({
      _tag: 'WatchLifecycle',
      operation: 'delete',
      watches: [{ username: 'one' }, { accountId: '222' }],
    });
    expect(command('recover', 'notify', 'retry', 'entry-1', 'entry-2')).toEqual(
      expect.objectContaining({
        _tag: 'WatchRecover',
        action: 'notify',
        operation: 'retry',
        entryIds: ['entry-1', 'entry-2'],
      })
    );
  });

  it('parses selected and all Watch checks with local selectors', () => {
    expect(command('check', 'instagram', '12345', '--json')).toMatchObject({
      _tag: 'WatchCheck',
      watches: [{ username: 'instagram' }, { accountId: '12345' }],
    });
    expect(command('check', '--all')).toMatchObject({ _tag: 'WatchCheck' });
    expect(command('check', '12345', '--username')).toMatchObject({
      watches: [{ username: '12345' }],
    });
  });
  it.each([
    [['check'], 'needs WATCH selectors or --all'],
    [['check', 'instagram', '--all'], 'selectors or --all, not both'],
    [['check', '--all', '--username'], 'selectors or --all, not both'],
    [['check', 'instagram', '--kinds', 'posts'], 'Unknown option'],
    [['check', 'instagram', '--username', '--account-id'], 'either --account-id or --username'],
  ])('rejects invalid check grammar %j', (arguments_, message) =>
    expect(() => command(...arguments_)).toThrow(message)
  );

  it.each([
    [['add', 'someone', '--actions', 'collect'], 'needs --kinds and --actions'],
    [['add', 'someone', '--kinds', 'posts,posts', '--actions', 'collect'], 'Invalid --kinds'],
    [['set', 'someone'], 'needs --kinds or --actions'],
    [['pause'], 'needs at least one WATCH'],
    [['list', 'extra'], 'takes no WATCH'],
    [['show', 'someone', '--color'], 'Unknown option'],
    [['recover', 'notify', 'retry'], 'needs at least one ENTRY_ID'],
    [['recover', 'download', 'retry', 'entry-1'], 'Usage: gramgrab watch recover'],
    [['unknown'], '|recover|'],
  ])('rejects %j', (arguments_, message) => {
    expect(() => command(...arguments_)).toThrow(message);
  });

  it('lists every watch subcommand in HELP', () => {
    const helpSubcommands = [...HELP.matchAll(/gramgrab watch ([a-z|]+)/g)].flatMap(match =>
      (match[1] ?? '').split('|')
    );
    expect(helpSubcommands).toEqual(expect.arrayContaining(WATCH_SUBCOMMANDS));
  });
});

describe.concurrent('CLI login choice', SPAWNS_CLI, () => {
  it('sends --login linked on the request and parses the command as it would without', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Completed.make({
        result: Schema.decodeUnknownSync(WatchLifecycleResult)({
          _tag: 'WatchLifecycleResult',
          operation: 'pause',
          watches: [],
          unknownWatches: [],
        }),
      })
    );
    await runCliProcess(['watch', 'pause', 'instagram', '--login', 'linked', '--json'], endpoint);

    expect(server.requests).toMatchObject([
      { login: 'linked', command: { _tag: 'WatchLifecycle', operation: 'pause' } },
    ]);
    await server.close();
  });

  it('refuses a login other than main or linked', async () => {
    const result = await runCliProcess(['inspect', 'instagram', '--login', 'other'], 'unused');
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Use --login main or --login linked.');
  });
});

describe.concurrent('CLI export plan', SPAWNS_CLI, () => {
  it('sends a plan file as an Export with each operation, crop included', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Rejected.make({ failure: TransportFailure.make({ code: 'IPC_DISCONNECTED' }) })
    );
    const directory = await mkdtemp(join(tmpdir(), 'gramgrab-plan-'));
    const plan = join(directory, 'plan.json');
    const operation = {
      operationId: '6f1c2a4e-9b7d-4c3e-8a21-5d0f3b6e7a90',
      itemNumber: 1,
      mode: { _tag: 'DirectExport' },
      crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 },
    };
    await writeFile(plan, JSON.stringify([operation]));

    await runCliProcess(['export', 'instagram', '--plan', plan, '--json'], endpoint);

    expect(server.requests).toMatchObject([
      {
        command: {
          _tag: 'Export',
          sourceUrl: 'https://www.instagram.com/stories/instagram/',
          operations: [operation],
        },
      },
    ]);
    await server.close();
    await rm(directory, { recursive: true });
  });

  it.each([
    ['--plan', ['--plan']],
    ['--plan', ['--plan', '']],
    ['--plan', ['--plan', '--json']],
    ['--mode', ['--mode']],
    ['--at', ['--at']],
    ['--at', ['--item', '1', '--mode', 'frame', '--at', '--json']],
  ])('refuses %s without a value and sends nothing: %j', async (option, arguments_) => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Rejected.make({ failure: TransportFailure.make({ code: 'IPC_DISCONNECTED' }) })
    );

    const result = await runCliProcess(['export', 'instagram', ...arguments_], endpoint);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(`Missing value for ${option}.`);
    expect(server.requests).toEqual([]);
    await server.close();
  });
});

describe.concurrent('CLI watch process', SPAWNS_CLI, () => {
  it('prints every kind progress on stderr and a single unsuccessful terminal result on stdout', async () => {
    const endpoint = await testEndpoint();
    const watchId = 'ad7a60ff-5e9f-470f-b036-f116e32fda41';
    const outcomes = [
      KindBaselineRecorded.make({ kind: 'stories' }),
      KindCheckFailed.make({ kind: 'posts', code: 'IG_RESPONSE_SHAPE_UNKNOWN' }),
    ];
    const server = await answeringServer(endpoint, () => [
      ...outcomes.map(outcome =>
        Progress.make({
          phase: 'watch-check',
          watchCheck: WatchCheckProgress.make({ watchId, kind: outcome.kind, outcome }),
        })
      ),
      Completed.make({
        result: Schema.decodeUnknownSync(WatchCheckResult)({
          _tag: 'WatchCheckResult',
          outcomes: [{ watchId, accountId: '2002', username: 'instagram', kinds: outcomes }],
          unknownWatches: ['missing'],
        }),
      }),
    ]);
    const result = await runCliProcess(
      ['watch', 'check', 'instagram', 'missing', '--json'],
      endpoint
    );
    expect(result.code).toBe(1);
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      _tag: 'WatchCheckResult',
      unknownWatches: ['missing'],
    });
    const progress = result.stderr
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(progress).toMatchObject([
      { watchCheck: { kind: 'stories' } },
      { watchCheck: { kind: 'posts' } },
    ]);
    await server.close();
  });
  it('returns unsuccessful status and the next allowed time for a deferred check', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Completed.make({
        result: Schema.decodeUnknownSync(WatchCheckResult)({
          _tag: 'WatchCheckResult',
          outcomes: [
            {
              watchId: 'watch',
              accountId: '2002',
              username: 'instagram',
              kinds: [],
              deferredUntil: 1790859000000,
            },
          ],
          unknownWatches: [],
        }),
      })
    );
    const result = await runCliProcess(['watch', 'check', '--all', '--json'], endpoint);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcomes: [{ deferredUntil: 1790859000000 }],
    });
    await server.close();
  });
  it('returns success when every configured kind succeeds', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Completed.make({
        result: Schema.decodeUnknownSync(WatchCheckResult)({
          _tag: 'WatchCheckResult',
          outcomes: [
            {
              watchId: 'watch',
              accountId: '2002',
              username: 'instagram',
              kinds: [KindBaselineRecorded.make({ kind: 'stories' })],
            },
          ],
          unknownWatches: [],
        }),
      })
    );
    const result = await runCliProcess(['watch', 'check', '--all', '--json'], endpoint);
    expect(result.code).toBe(0);
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    await server.close();
  });

  it('exits 1 with the disclosure when add is not acknowledged', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Rejected.make({
        failure: CommandFailure.make({
          failure: OperationFailure.make({ code: 'WATCH_UNATTENDED_NOT_ACCEPTED', scope: 'batch' }),
          detail: UnattendedDisclosure.make({ text: UNATTENDED_DISCLOSURE }),
        }),
      })
    );

    const result = await runCliProcess(
      ['watch', 'add', 'someone', '--kinds', 'posts', '--actions', 'collect', '--json'],
      endpoint
    );

    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      _tag: 'CommandFailure',
      detail: { text: UNATTENDED_DISCLOSURE },
    });
    expect(server.requests[0]?.command).toMatchObject({ acceptUnattended: false });
    await server.close();
  });

  it('exits 1 when a lifecycle command names an unknown Watch, keeping other outcomes', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Completed.make({
        result: WatchLifecycleResult.make({
          operation: 'pause',
          watches: [],
          unknownWatches: ['missing'],
        }),
      })
    );

    const result = await runCliProcess(['watch', 'pause', 'missing', '--json'], endpoint);

    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ unknownWatches: ['missing'] });
    await server.close();
  });

  it('exits 1 with a --json rejection as the one stdout line', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () => [
      Progress.make({ phase: 'resolving' }),
      Rejected.make({ failure: TransportFailure.make({ code: 'PROTOCOL_VERSION_UNSUPPORTED' }) }),
    ]);

    const result = await runCliProcess(['watch', 'list', '--json'], endpoint);

    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      _tag: 'TransportFailure',
      code: 'PROTOCOL_VERSION_UNSUPPORTED',
    });
    expect(JSON.parse(result.stderr)).toEqual({ type: 'progress', phase: 'resolving' });
    await server.close();
  });

  it('exits 1 with a rejection on stderr without --json', async () => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () =>
      Rejected.make({ failure: TransportFailure.make({ code: 'PROTOCOL_VERSION_UNSUPPORTED' }) })
    );

    const result = await runCliProcess(['watch', 'list'], endpoint);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('PROTOCOL_VERSION_UNSUPPORTED');
    await server.close();
  });
});

describe.concurrent('CLI output', () => {
  it('prints help and exits 0', SPAWNS_CLI, async () => {
    await expect(runCliProcess(['--help'])).resolves.toMatchObject({ code: 0, stdout: HELP });
  });

  it('starts from TypeScript source through the development launcher', SPAWNS_CLI, async () => {
    await expect(runNode([SOURCE_LAUNCHER, '--help'])).resolves.toMatchObject({
      code: 0,
      stdout: HELP,
    });
  });

  it.each([false, true])(
    'rejects invalid source input with exit code 2 (%s JSON)',
    SPAWNS_CLI,
    async json => {
      const result = await runCliProcess([
        'inspect',
        'not-an-instagram-url',
        ...(json ? ['--json'] : []),
      ]);

      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      if (json) {
        expect(JSON.parse(result.stderr)).toEqual({
          type: 'error',
          message: expect.stringContaining('Invalid SOURCE: expected an Instagram URL'),
        });
      } else {
        expect(result.stderr).toContain('Invalid SOURCE: expected an Instagram URL');
      }
    }
  );

  it('prints the release version from the root package.json', SPAWNS_CLI, async () => {
    const result = await runCliProcess(['--version']);

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${packageJson.version}\n`);
  });

  it(
    'rejects WhatsApp Status input with its browser-extension boundary message and exit code 2',
    SPAWNS_CLI,
    async () => {
      const result = await runCliProcess(['inspect', 'https://web.whatsapp.com/status/123']);

      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'WhatsApp Status downloads are only available in the browser extension.\n'
      );
    }
  );

  it('bounds JSON progress while preserving phase transitions and completion', () => {
    const lines: string[] = [];
    const print = createProgressPrinter(true, line => lines.push(line));
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000001');
    const itemNumber = HumanItemNumber.make(1);
    for (let index = 0; index <= 2_900; index++)
      print(
        Progress.make({
          operationId,
          itemNumber,
          phase: index < 2_000 ? 'silent-copy' : 'silent-validation',
          progress: index / 2_900,
        })
      );

    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines.some(line => line.includes('"phase":"silent-copy"'))).toBe(true);
    expect(lines.some(line => line.includes('"phase":"silent-validation"'))).toBe(true);
    expect(lines.at(-1)).toContain('"progress":1');
  });
});

describe('CLI request lifecycle', () => {
  it.each(['missing.sock', join('missing', 'gramgrab.sock')])(
    'normalizes a missing IPC endpoint at %s',
    async missing => {
      const directory = await mkdtemp(join(tmpdir(), 'gramgrab-cli-'));
      temporaryDirectories.push(directory);
      const endpoint = join(directory, missing);

      await expect(request(Status.make({}), () => undefined, { endpoint })).rejects.toMatchObject({
        code: 'IPC_UNAVAILABLE',
        message: expect.stringContaining('IPC_UNAVAILABLE'),
      });
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses an endpoint in a directory other users can write without sending to it',
    async () => {
      const endpoint = await testEndpoint();
      let receivedBytes = 0;
      const server = createServer(socket =>
        socket.on('data', chunk => (receivedBytes += chunk.length))
      );
      await new Promise<void>(resolve => server.listen(endpoint, resolve));
      await chmod(dirname(endpoint), 0o777);

      await expect(request(Status.make({}), () => undefined, { endpoint })).rejects.toThrow(
        `GramGrab refuses ${endpoint} because ${dirname(endpoint)} is not a directory`
      );

      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
      expect(receivedBytes).toBe(0);
    }
  );

  it.each([false, true])('rejects a clean disconnect after accepted=%s', async accept => {
    const endpoint = await testEndpoint();
    const server = await disconnectingServer(endpoint, accept);

    await expect(
      request(Status.make({}), () => undefined, {
        endpoint,
        acceptanceTimeoutMs: 100,
        terminalTimeoutMs: 100,
      })
    ).rejects.toThrow('IPC disconnected before a terminal response.');

    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('sends correlated cancellation after an accepted request is aborted', async () => {
    const endpoint = await testEndpoint();
    const messages: unknown[] = [];
    const server = createServer(socket => {
      const decoder = new FrameDecoder();
      socket.on('data', chunk => {
        if (typeof chunk === 'string') return;
        for (const frame of decoder.push(chunk)) {
          const incoming = Effect.runSync(decodeClientMessage(decodeJsonFrame(frame)));
          messages.push(incoming);
          if (!('command' in incoming)) continue;
          socket.write(
            encodeJsonFrame(
              Schema.encodeSync(Event)(
                Event.make({
                  version: PROTOCOL_VERSION,
                  requestId: incoming.requestId,
                  event: Accepted.make({}),
                })
              )
            )
          );
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(endpoint, resolve);
    });
    const controller = new AbortController();
    const pending = request(
      Status.make({}),
      event => {
        if (event._tag === 'Accepted') controller.abort();
      },
      { endpoint, signal: controller.signal }
    );

    await expect(pending).rejects.toThrow('Request cancelled.');
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      _tag: 'CancelRequest',
      requestId: (messages[0] as { requestId: string }).requestId,
    });
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });
});

describe('version skew hint', () => {
  const status = (extensionVersion: string, hostVersion: string) =>
    StatusResult.make({
      browser: 'chromium',
      extensionVersion,
      hostVersion,
      protocolVersion: PROTOCOL_VERSION,
      compatible: true,
    });

  it('stays quiet when the extension and native host match', () => {
    expect(versionSkewHint(status('1.2.0', '1.2.0'))).toBeUndefined();
  });

  it('points at gramgrab update when they differ', () => {
    expect(versionSkewHint(status('1.3.0', '1.2.0'))).toContain('gramgrab update');
  });
});

describe('CLI Watch attention and inbox grammar', () => {
  const command = (...args: string[]) => parseCliArguments(['watch', ...args]).command;
  it('parses attention IDs and optional local inbox selectors', () => {
    expect(command('needs', '--json')).toMatchObject({ _tag: 'WatchNeeds' });
    expect(command('retry', 'action.notify.entry-1', 'missing')).toMatchObject({
      _tag: 'WatchAttentionRecover',
      operation: 'retry',
      attentionIds: ['action.notify.entry-1', 'missing'],
    });
    expect(command('confirm', 'uncertain.entry-1.0')).toMatchObject({ operation: 'confirm' });
    expect(command('inbox', 'list', '123', '--username')).toMatchObject({
      _tag: 'WatchInboxList',
      watch: { _tag: 'UsernameSelector', username: '123' },
    });
    expect(command('inbox', 'remove', 'entry-1', 'missing')).toMatchObject({
      _tag: 'WatchInboxRemove',
      entryIds: ['entry-1', 'missing'],
    });
  });
  it.each([
    ['direct', [], { _tag: 'DirectExport' }],
    ['frame', ['--at', '8.5'], { _tag: 'FrameExport', timestampSeconds: 8.5 }],
    ['silent', ['--reencode', 'require'], { _tag: 'SilentExport', reencode: 'require' }],
  ] as const)('parses %s inbox Export with rotation', (mode, options, expected) => {
    expect(
      command('inbox', 'export', 'entry-1', '--mode', mode, ...options, '--rotate', '270', '--json')
    ).toMatchObject({
      _tag: 'WatchInboxExport',
      entryIds: ['entry-1'],
      settings: { mode: expected, rotation: 270 },
    });
  });
  it('parses frozen retries with explicit recovery', () => {
    const planId = 'ad7a60ff-5e9f-470f-b036-f116e32fda41';
    expect(command('inbox', 'retry', 'entry-1', planId, '--recovery', 'original')).toMatchObject({
      _tag: 'WatchInboxRetry',
      plans: [{ entryId: 'entry-1', planId }],
      recovery: 'original',
    });
  });
  it.each([
    ['needs', 'extra'],
    ['dismiss'],
    ['retry', 'id', '--all'],
    ['inbox', 'list', '--username'],
    ['inbox', 'list', 'instagram', '--at', '5'],
    ['inbox', 'remove', 'id', '--mode', 'frame'],
    ['inbox', 'export', 'id', '--at', '5'],
    ['inbox', 'export', 'id', '--mode', 'frame', '--at', 'Infinity'],
    ['inbox', 'export', 'id', '--mode', 'silent'],
    ['inbox', 'export', 'id', '--rotate', '45'],
    ['inbox', 'retry', 'id'],
    ['inbox', 'retry', 'id', 'bad-plan'],
  ])('rejects invalid grammar %j', (...args) => expect(() => command(...args)).toThrow());
});

describe.concurrent('CLI partial terminal results', SPAWNS_CLI, () => {
  it.each([
    {
      args: ['watch', 'needs'],
      code: 0,
      result: { _tag: 'WatchNeedsResult', items: [], watches: [], entries: [] },
    },
    {
      args: ['watch', 'dismiss', 'attention-1'],
      code: 0,
      result: {
        _tag: 'WatchAttentionRecoverResult',
        recoveredAttentionIds: ['attention-1'],
        refused: [],
        failures: [],
        unknownAttentionIds: [],
      },
    },
    {
      args: ['watch', 'retry', 'attention-1', 'attention-2'],
      code: 1,
      result: {
        _tag: 'WatchAttentionRecoverResult',
        recoveredAttentionIds: ['attention-1'],
        refused: [],
        failures: [
          {
            attentionId: 'attention-2',
            outcome: { entryId: 'entry-2', state: 'failed', code: 'WATCH_NOTIFY_FAILED' },
          },
        ],
        unknownAttentionIds: [],
      },
    },
    {
      args: ['watch', 'confirm', 'missing'],
      code: 1,
      result: {
        _tag: 'WatchAttentionRecoverResult',
        recoveredAttentionIds: [],
        refused: [],
        failures: [],
        unknownAttentionIds: ['missing'],
      },
    },
    {
      args: ['watch', 'inbox', 'export', 'entry-1'],
      code: 0,
      result: {
        _tag: 'WatchInboxExportResult',
        outcomes: [{ entryId: 'entry-1', accepted: 1, failures: [] }],
        unknownEntryIds: [],
      },
    },
    {
      args: ['watch', 'inbox', 'export', 'entry-1', 'missing'],
      code: 1,
      result: {
        _tag: 'WatchInboxExportResult',
        outcomes: [
          {
            entryId: 'entry-1',
            accepted: 1,
            failures: [{ child: 1, code: 'BROWSER_DOWNLOAD_NETWORK_FAILED' }],
          },
        ],
        unknownEntryIds: ['missing'],
      },
    },
    {
      args: ['watch', 'inbox', 'remove', 'entry-1', 'missing'],
      code: 1,
      result: {
        _tag: 'WatchInboxRemoveResult',
        removedEntryIds: ['entry-1'],
        unknownEntryIds: ['missing'],
      },
    },
    {
      args: ['history', 'redownload', 'entry-1'],
      code: 0,
      result: {
        _tag: 'HistoryRedownloadResult',
        outcomes: [{ _tag: 'HistoryRedownloadStarted', entryId: 'entry-1' }],
        unknownEntryIds: [],
      },
    },
    {
      args: ['history', 'redownload', 'entry-1', 'entry-2'],
      code: 1,
      result: {
        _tag: 'HistoryRedownloadResult',
        outcomes: [
          { _tag: 'HistoryRedownloadStarted', entryId: 'entry-1' },
          {
            _tag: 'HistoryRedownloadFailed',
            entryId: 'entry-2',
            failure: { code: 'WATCH_AVATAR_CHANGED', scope: 'item' },
          },
        ],
        unknownEntryIds: [],
      },
    },
    {
      args: ['history', 'redownload', 'missing'],
      code: 1,
      result: { _tag: 'HistoryRedownloadResult', outcomes: [], unknownEntryIds: ['missing'] },
    },
    {
      args: ['history', 'remove', 'entry-1', 'missing'],
      code: 1,
      result: {
        _tag: 'HistoryRemoveResult',
        removedEntryIds: ['entry-1'],
        unknownEntryIds: ['missing'],
      },
    },
  ])('keeps one stdout result and exit $code for $args', async ({ args, code, result }) => {
    const endpoint = await testEndpoint();
    const server = await answeringServer(endpoint, () => [
      Progress.make({ phase: 'resolving' }),
      Completed.make({ result: Schema.decodeUnknownSync(CommandResult)(result) }),
    ]);
    try {
      const output = await runCliProcess([...args, '--json'], endpoint);
      expect(output.code).toBe(code);
      expect(output.stdout.trim().split('\n')).toHaveLength(1);
      expect(JSON.parse(output.stdout)).toEqual(result);
      expect(
        output.stderr
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
      ).toEqual([{ type: 'progress', phase: 'resolving' }]);
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});
