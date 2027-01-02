import { connect } from 'node:net';
import { readFile } from 'node:fs/promises';
import { Effect, Match, Schema } from 'effect';
import {
  CancelRequest,
  DebugExport,
  DebugGet,
  DirectExport,
  Export,
  ExportOperation,
  FrameExport,
  HistoryClear,
  HistoryList,
  HistoryRedownload,
  HistoryRemove,
  HumanItemNumber,
  Inspect,
  InstantsInspect,
  InstantsExport,
  OperationId,
  SilentExport,
  Status,
  decodeEvent,
  decodeJsonFrame,
  encodeJsonFrame,
  FrameDecoder,
  PROTOCOL_VERSION,
  Request,
  type Command,
  type CommandResult,
  type EventPayload,
  type ExportMode,
  type InstagramLogin,
  type InspectResult,
  type InstantsInspectResult,
  SilentReencode,
} from '@gramgrab/protocol';
import { assertPrivateIpcEndpoint, localIpcEndpoint } from '@gramgrab/protocol/ipc';
import { version } from '../../../package.json';
import { update, versionSkewHint } from './update.ts';
import { updateNotice } from './update-notice.ts';
import { parseWatchArguments } from './watch.ts';

export class IpcUnavailableError extends Error {
  readonly code = 'IPC_UNAVAILABLE';

  constructor(override readonly cause: unknown) {
    super(
      'IPC_UNAVAILABLE: no browser-started native host owns the endpoint. Confirm registration, keep the extension enabled, and reload the browser.'
    );
    this.name = 'IpcUnavailableError';
  }
}

const endpoint = localIpcEndpoint();

export interface ParsedCli {
  readonly command: Command;
  readonly json: boolean;
  readonly expandAll?:
    | { readonly origin: 'source'; readonly sourceUrl: string; readonly mode: ExportMode }
    | { readonly origin: 'instants'; readonly mode: ExportMode };
}

export const HELP = `GramGrab CLI

Usage:
  gramgrab help
  gramgrab version
  gramgrab update
  gramgrab status [--json]
  gramgrab inspect SOURCE [--json]
  gramgrab instants inspect [--json]
  gramgrab instants export [--item NUMBER ...] [--mode direct] [--json]
  gramgrab instants export [--item NUMBER ...] --mode frame [--at SECONDS] [--json]
  gramgrab instants export [--item NUMBER ...] --mode silent --reencode forbid|allow|require [--json]
  gramgrab export SOURCE [--item NUMBER ...] [--mode direct] [--json]
  gramgrab export SOURCE [--item NUMBER ...] --mode frame [--at SECONDS] [--json]
  gramgrab export SOURCE [--item NUMBER ...] --mode silent --reencode forbid|allow|require [--json]
  gramgrab export SOURCE --plan FILE|- [--json]
  gramgrab history list|remove|clear|redownload [ENTRY_ID ...] [--json]
  gramgrab debug get|export [--json]
  gramgrab watch list [--json]
  gramgrab watch show WATCH [--json]
  gramgrab watch check WATCH...|--all [--json]
  gramgrab watch add TARGET --kinds K[,K] --actions A[,A] --accept-unattended [--json]
  gramgrab watch set WATCH [--kinds K[,K]] [--actions A[,A]] [--json]
  gramgrab watch pause|resume|delete WATCH ... [--json]
  gramgrab watch move WATCH_ID ... [--json]
  gramgrab watch needs [--json]
  gramgrab watch retry|dismiss|confirm ATTENTION_ID... [--json]
  gramgrab watch recover notify retry|dismiss ENTRY_ID... [--json]
  gramgrab watch inbox list [WATCH] [--json]
  gramgrab watch inbox remove ENTRY_ID... [--json]
  gramgrab watch inbox export ENTRY_ID... [--mode direct|frame|silent] [--at SECONDS]
    [--reencode forbid|allow|require] [--rotate 90|180|270] [--json]
  gramgrab watch inbox retry ENTRY_ID PLAN_ID... [--recovery original|reencode] [--json]

Sources:
  SOURCE may be an Instagram post, reel, story, highlight, or profile URL. A bare username (without
  @) targets that account's active Stories. Profile URLs resolve the account avatar.
  WhatsApp Status downloads are only available in the browser extension.

Examples:
  gramgrab inspect instagram
  gramgrab export instagram --item 3 --mode frame --at 5

  Export defaults to every item found by a fresh inspection. Use --item to select specific items.
  Repeated --item starts another operation and may specify a different mode.

Export modes:
  direct  Download the original media. This is the default when --mode is omitted.
  frame   Export a video frame. --at defaults to 5 seconds and clamps to the video duration.
  silent  Remove audio. forbid permits stream copy only, allow permits re-encoding when needed,
          and require always permits re-encoding. JSON mode never prompts.

Watches (Beta):
  A Watch follows one Instagram account and checks it about twice a day while your browser is
  open, using your signed-in Instagram session. Watches belong to one Instagram login, and their
  state stays in the extension.
  Kinds are posts, stories, instants, and avatar. Actions are notify, download, and collect. Each
  kind's first check only records a baseline. set replaces the kinds or actions you give it.
  TARGET is a username or profile URL. WATCH is a username, a numeric account ID, or a Watch ID;
  all digits mean an account ID. --account-id or --username forces one reading. A Watch ID lets
  set, pause, resume, delete, and move act on any Watch whichever login owns it; show, check, and
  inbox reach only the active login's Watches.
  add needs --accept-unattended every time; without it, the rejection includes the disclosure to
  read first.

Logins (Beta, Chromium):
  --login main|linked runs inspect, export, instants, history redownload, and watch commands as
  your main Instagram login (the default) or the second login linked on the Watches page.

Plans:
  --plan reads an array of protocol ExportOperation objects from a file or stdin (-). Plans retain
  stable operation IDs and optional media identities for retries.

Updating:
  gramgrab update installs the latest release's CLI and native host on Linux and macOS. Once per UTC
  day, other commands check for a newer release and mention it on stderr. JSON mode and non-terminal
  stderr never check.

Output and exit status:
  A terminal result is the command's result or its rejection. --json emits compact
  newline-delimited progress on stderr and the terminal result as one JSON line on stdout. Without
  --json, a rejection prints on stderr. A command can end with no terminal result, such as after
  refused arguments, an unreachable extension, a dropped connection, a timeout, or a cancel. The
  CLI then prints an error on stderr, as {"type":"error","message":...} with --json. Exit 0 means
  full success, 1 means rejection or a partial item failure, and 2 means no terminal result.
  History commands affect only extension-owned history. Debug export uses the extension's
  structural-only diagnostics report.
`;

function optionValue(name: string, value: string | undefined): string {
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}.`);
  return value;
}

function option(arguments_: readonly string[], name: string): string | undefined {
  const index = arguments_.indexOf(name);
  return index < 0 ? undefined : optionValue(name, arguments_[index + 1]);
}

function required(value: string | undefined, message: string): string {
  if (!value) throw new Error(message);
  return value;
}

const INSTAGRAM_USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
const INVALID_SOURCE_MESSAGE =
  'Invalid SOURCE: expected an Instagram URL or bare username containing only letters, numbers, periods, or underscores.';
const WHATSAPP_STATUS_UNAVAILABLE_MESSAGE =
  'WhatsApp Status downloads are only available in the browser extension.';
const BARE_NON_SOURCE_HOSTS = new Set([
  'wa.me',
  'whatsapp.com',
  'www.whatsapp.com',
  'web.whatsapp.com',
]);
const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com']);

function parseHttpUrl(value: string): URL | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) ? url : undefined;
}

function resolveSourceUrl(value: string | undefined, message: string): string {
  const source = required(value, message);
  if (source.startsWith('-')) throw new Error(message);
  const normalizedSource = source.toLowerCase();
  const url = parseHttpUrl(source);
  if (url?.hostname === 'web.whatsapp.com') throw new Error(WHATSAPP_STATUS_UNAVAILABLE_MESSAGE);
  if (BARE_NON_SOURCE_HOSTS.has(normalizedSource)) throw new Error(INVALID_SOURCE_MESSAGE);
  if (INSTAGRAM_USERNAME.test(source)) return `https://www.instagram.com/stories/${source}/`;
  if (url && INSTAGRAM_HOSTS.has(url.hostname)) return source;
  throw new Error(INVALID_SOURCE_MESSAGE);
}

function requiredIds(values: readonly string[]): readonly string[] {
  if (values.length === 0) throw new Error('Missing ENTRY_ID.');
  return values;
}

function itemNumber(value: string | undefined) {
  return Schema.decodeUnknownSync(HumanItemNumber)(
    Number(required(value, 'Missing --item NUMBER.'))
  );
}

function operationId() {
  return OperationId.make(crypto.randomUUID());
}

function exportMode(arguments_: readonly string[]): ExportMode {
  const mode = option(arguments_, '--mode') ?? 'direct';
  const timestampSeconds = Number(option(arguments_, '--at') ?? '5');
  const reencode = option(arguments_, '--reencode');
  const parsed =
    mode === 'direct'
      ? DirectExport.make({})
      : mode === 'frame'
        ? FrameExport.make({ timestampSeconds })
        : mode === 'silent'
          ? SilentExport.make({
              reencode: Schema.decodeUnknownSync(SilentReencode)(
                required(reencode, 'Missing --reencode forbid|allow|require.')
              ),
            })
          : undefined;
  if (!parsed) throw new Error(`Unknown export mode: ${mode}`);
  return parsed;
}

function exportOperation(arguments_: readonly string[]): ExportOperation {
  return ExportOperation.make({
    operationId: operationId(),
    itemNumber: itemNumber(option(arguments_, '--item')),
    mode: exportMode(arguments_),
  });
}

function validateInstantsArguments(arguments_: readonly string[], action: 'inspect' | 'export') {
  const valueOptions =
    action === 'inspect' ? new Set<string>() : new Set(['--item', '--mode', '--at', '--reencode']);
  const options = arguments_.slice(2).values();
  for (const argument of options) {
    if (argument === '--json') continue;
    if (!valueOptions.has(argument))
      throw new Error(`gramgrab instants ${action} does not accept a Source argument.`);
    optionValue(argument, options.next().value);
  }
}

function exportCommand(arguments_: readonly string[]): ParsedCli {
  const sourceUrl = resolveSourceUrl(arguments_[1], 'Missing export SOURCE.');
  if (option(arguments_, '--plan'))
    throw new Error('Structured plans must be loaded asynchronously with --plan - or a file path.');
  const itemIndexes = arguments_.flatMap((value, index) => (value === '--item' ? [index] : []));
  if (itemIndexes.length === 0)
    return {
      command: Inspect.make({ sourceUrl }),
      json: arguments_.includes('--json'),
      expandAll: { sourceUrl, origin: 'source', mode: exportMode(arguments_) },
    };
  const operations = itemIndexes.map((start, index) =>
    exportOperation(arguments_.slice(start, itemIndexes[index + 1] ?? arguments_.length))
  );
  return {
    command: Export.make({ sourceUrl, operations }),
    json: arguments_.includes('--json'),
  };
}

// fallow-ignore-next-line complexity
export function parseCliArguments(arguments_: readonly string[]): ParsedCli {
  const json = arguments_.includes('--json');
  const command = arguments_[0] ?? 'status';
  if (command === 'status') return { command: Status.make({}), json };
  if (command === 'inspect')
    return {
      command: Inspect.make({
        sourceUrl: resolveSourceUrl(arguments_[1], 'Missing inspect SOURCE.'),
      }),
      json,
    };
  if (command === 'export') return exportCommand(arguments_);
  if (command === 'instants') {
    const action = arguments_[1];
    const instantArguments = [action ?? '', ...arguments_.slice(2)];
    if (action === 'inspect') {
      validateInstantsArguments(arguments_, action);
      return { command: InstantsInspect.make({}), json };
    }
    if (action === 'export') {
      validateInstantsArguments(arguments_, action);
      const itemIndexes = instantArguments.flatMap((value, index) =>
        value === '--item' ? [index] : []
      );
      if (itemIndexes.length === 0)
        return {
          command: InstantsInspect.make({}),
          json,
          expandAll: { origin: 'instants', mode: exportMode(instantArguments) },
        };
      return {
        command: InstantsExport.make({
          operations: itemIndexes.map((start, index) =>
            exportOperation(
              instantArguments.slice(start, itemIndexes[index + 1] ?? instantArguments.length)
            )
          ),
        }),
        json,
      };
    }
    throw new Error('Usage: gramgrab instants inspect|export');
  }
  if (command === 'history') {
    const action = arguments_[1];
    const entryIds = arguments_.slice(2).filter(value => value !== '--json');
    if (action === 'list') return { command: HistoryList.make({}), json };
    if (action === 'clear') return { command: HistoryClear.make({}), json };
    if (action === 'remove')
      return {
        command: HistoryRemove.make({
          entryIds: requiredIds(entryIds),
        }),
        json,
      };
    if (action === 'redownload')
      return {
        command: HistoryRedownload.make({
          entryIds: requiredIds(entryIds),
        }),
        json,
      };
    throw new Error('Usage: gramgrab history list|remove|clear|redownload');
  }
  if (command === 'watch') return { command: parseWatchArguments(arguments_.slice(1)), json };
  if (command === 'debug') {
    if (arguments_[1] === 'get') return { command: DebugGet.make({}), json };
    if (arguments_[1] === 'export') return { command: DebugExport.make({}), json };
    throw new Error('Usage: gramgrab debug get|export');
  }
  throw new Error(`Unknown command: ${command}`);
}

/** Takes `--login main|linked` out of the arguments, so every command parses as it would without. */
export function takeLogin(arguments_: readonly string[]): {
  readonly login?: InstagramLogin;
  readonly rest: readonly string[];
} {
  const index = arguments_.indexOf('--login');
  if (index < 0) return { rest: arguments_ };
  const value = arguments_[index + 1];
  if (value !== 'main' && value !== 'linked')
    throw new Error('Use --login main or --login linked.');
  return { login: value, rest: arguments_.filter((_, at) => at !== index && at !== index + 1) };
}

async function parse(arguments_: readonly string[]): Promise<ParsedCli> {
  const plan = option(arguments_, '--plan');
  if (!plan) return parseCliArguments(arguments_);
  if (arguments_[0] !== 'export') throw new Error('--plan is only valid with export.');
  const sourceUrl = resolveSourceUrl(arguments_[1], 'Missing export SOURCE.');
  const input = plan === '-' ? await readStandardInput() : await readFile(plan, 'utf8');
  const value: unknown = JSON.parse(input);
  const command = await Effect.runPromise(
    Schema.decodeUnknown(Export)({ _tag: 'Export', sourceUrl, operations: value })
  );
  return { command, json: arguments_.includes('--json') };
}

async function readStandardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function normalizeIpcConnectionError(error: unknown): unknown {
  if (!isIpcUnavailableError(error)) return error;
  return new IpcUnavailableError(error);
}

function isIpcUnavailableError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return error.code === 'ENOENT' || error.code === 'ECONNREFUSED';
}

export async function request(
  command: Command,
  onEvent: (event: EventPayload) => void,
  options: {
    readonly signal?: AbortSignal;
    readonly login?: InstagramLogin;
    readonly endpoint?: string;
    readonly acceptanceTimeoutMs?: number;
    readonly terminalTimeoutMs?: number;
  } = {}
): Promise<EventPayload> {
  const requestId = crypto.randomUUID();
  const value = Schema.decodeUnknownSync(Request)({
    version: PROTOCOL_VERSION,
    requestId,
    command,
    ...(options.login ? { login: options.login } : {}),
  });
  const target = options.endpoint ?? endpoint;
  await assertPrivateIpcEndpoint(target).catch(error => {
    throw normalizeIpcConnectionError(error);
  });
  return new Promise((resolve, reject) => {
    const socket = connect(target);
    const decoder = new FrameDecoder();
    let settled = false;
    let connected = false;
    let terminalTimeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(acceptanceTimeout);
      if (terminalTimeout) clearTimeout(terminalTimeout);
      options.signal?.removeEventListener('abort', abort);
      action();
    };
    const cancel = () => {
      if (!socket.destroyed && connected)
        socket.write(
          encodeJsonFrame(
            Schema.encodeSync(CancelRequest)(
              CancelRequest.make({ version: PROTOCOL_VERSION, requestId: value.requestId })
            )
          )
        );
      if (connected) socket.end();
      else socket.destroy();
    };
    const abort = () => {
      cancel();
      finish(() => reject(new Error('Request cancelled.')));
    };
    const disconnected = () => {
      finish(() => reject(new Error('IPC disconnected before a terminal response.')));
    };
    const acceptanceTimeout = setTimeout(() => {
      socket.destroy();
      finish(() => reject(new Error('Timed out waiting for the extension.')));
    }, options.acceptanceTimeoutMs ?? 5_000);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    socket.on('connect', () => {
      connected = true;
      if (!settled) socket.write(encodeJsonFrame(Schema.encodeSync(Request)(value)));
    });
    socket.on('data', chunk => {
      try {
        if (typeof chunk === 'string') return socket.destroy();
        for (const frame of decoder.push(chunk)) {
          const event = Effect.runSync(decodeEvent(decodeJsonFrame(frame)));
          if (event.requestId !== requestId) continue;
          onEvent(event.event);
          if (event.event._tag === 'Accepted') {
            clearTimeout(acceptanceTimeout);
            terminalTimeout = setTimeout(
              () => {
                cancel();
                finish(() => reject(new Error('Timed out waiting for command completion.')));
              },
              options.terminalTimeoutMs ?? 30 * 60_000
            );
            continue;
          }
          if (event.event._tag === 'Progress') continue;
          socket.end();
          finish(() => resolve(event.event));
        }
      } catch (error) {
        socket.destroy();
        finish(() => reject(error));
      }
    });
    socket.on('error', error => {
      finish(() => reject(normalizeIpcConnectionError(error)));
    });
    socket.on('end', disconnected);
    socket.on('close', disconnected);
  });
}

export function createProgressPrinter(
  json: boolean,
  write: (value: string) => void = value => process.stderr.write(value)
): (event: EventPayload) => void {
  const states = new Map<string, { phase: string; milestone: number }>();
  return event => {
    if (event._tag !== 'Progress') return;
    if (event.watchCheck) {
      write(
        json
          ? `${JSON.stringify({ type: 'progress', phase: event.phase, watchCheck: event.watchCheck })}\n`
          : `watch ${event.watchCheck.watchId} ${event.watchCheck.kind}: ${event.watchCheck.outcome._tag}\n`
      );
      return;
    }
    const key = progressKey(event);
    const previous = states.get(key);
    const milestone = progressMilestone(event.progress);
    if (!shouldPrintProgress(previous, event.phase, milestone)) return;
    states.set(key, {
      phase: event.phase,
      milestone: nextProgressMilestone(previous, event.phase, milestone),
    });
    const progress = milestone < 0 ? undefined : milestone / 4;
    write(formatProgress(event, progress, json));
  };
}

function progressKey(event: Extract<EventPayload, { readonly _tag: 'Progress' }>): string {
  if (event.operationId) return event.operationId;
  return event.itemNumber ? `item:${event.itemNumber}` : 'item:batch';
}

function progressMilestone(progress: number | undefined): number {
  return progress === undefined ? -1 : Math.min(4, Math.floor(progress * 4 + 0.000_001));
}

function shouldPrintProgress(
  previous: { phase: string; milestone: number } | undefined,
  phase: string,
  milestone: number
): boolean {
  return previous?.phase !== phase || milestone > previous.milestone;
}

function nextProgressMilestone(
  previous: { phase: string; milestone: number } | undefined,
  phase: string,
  milestone: number
): number {
  return previous?.phase === phase ? Math.max(previous.milestone, milestone) : milestone;
}

function formatProgress(
  event: Extract<EventPayload, { readonly _tag: 'Progress' }>,
  progress: number | undefined,
  json: boolean
): string {
  if (!json)
    return `${event.phase}${event.itemNumber ? ` - item ${event.itemNumber}` : ''}${progress === undefined ? '' : ` - ${Math.round(progress * 100)}%`}\n`;
  return `${JSON.stringify({
    type: 'progress',
    ...(event.operationId ? { operationId: event.operationId } : {}),
    ...(event.itemNumber ? { itemNumber: event.itemNumber } : {}),
    phase: event.phase,
    ...(progress === undefined ? {} : { progress }),
  })}\n`;
}

function requestsHelp(arguments_: readonly string[]): boolean {
  return (
    ['help', '--help', '-h'].includes(arguments_[0] ?? '') ||
    arguments_.includes('--help') ||
    arguments_.includes('-h')
  );
}

/** A completed result that still reports an item or Watch it could not handle. */
function unsuccessful(result: CommandResult): boolean {
  const cannotFail = () => false;
  const hasUnknownEntries = (result: { readonly unknownEntryIds: readonly string[] }) =>
    result.unknownEntryIds.length > 0;
  return Match.valueTags(result, {
    StatusResult: cannotFail,
    EchoResult: cannotFail,
    InspectResult: cannotFail,
    InstantsInspectResult: cannotFail,
    HistoryListResult: cannotFail,
    HistoryClearResult: cannotFail,
    DebugGetResult: cannotFail,
    DebugExportResult: cannotFail,
    WatchListResult: cannotFail,
    WatchNeedsResult: cannotFail,
    WatchShowResult: cannotFail,
    WatchAddResult: cannotFail,
    WatchSetResult: cannotFail,
    WatchesExportResult: cannotFail,
    WatchInboxListResult: cannotFail,
    ExportResult: result => result.outcomes.some(outcome => outcome._tag !== 'ItemSucceeded'),
    HistoryRemoveResult: hasUnknownEntries,
    HistoryRedownloadResult: result =>
      hasUnknownEntries(result) ||
      result.outcomes.some(outcome => outcome._tag === 'HistoryRedownloadFailed'),
    WatchesImportResult: result => result.unconfirmed.length > 0 || result.stopped !== undefined,
    WatchCheckResult: result =>
      result.unknownWatches.length > 0 ||
      result.outcomes.some(
        outcome =>
          outcome.deferredUntil !== undefined ||
          outcome.kinds.some(
            kind =>
              kind._tag === 'KindCheckFailed' ||
              (kind._tag === 'KindCheckSkipped' && kind.reason !== 'kind-off')
          )
      ),
    WatchLifecycleResult: result => result.unknownWatches.length > 0,
    WatchMoveResult: result => result.unknownWatches.length > 0 || result.alreadyWatched.length > 0,
    WatchAttentionRecoverResult: result =>
      result.refused.length > 0 ||
      result.failures.length > 0 ||
      result.unknownAttentionIds.length > 0,
    WatchInboxRemoveResult: hasUnknownEntries,
    WatchInboxExportResult: result =>
      hasUnknownEntries(result) ||
      result.outcomes.some(
        outcome =>
          outcome.failures.length > 0 ||
          (outcome.skipped?.length ?? 0) > 0 ||
          outcome.warning !== undefined
      ),
    WatchRecoverResult: result =>
      result.refused.length > 0 ||
      hasUnknownEntries(result) ||
      (result.outcomes?.some(outcome => outcome.state !== 'recovered') ?? false),
  });
}

function printTerminal(event: EventPayload, json: boolean): void {
  if (event._tag === 'Rejected') {
    (json ? process.stdout : process.stderr).write(`${JSON.stringify(event.failure)}\n`);
    process.exitCode = 1;
    return;
  }
  if (event._tag !== 'Completed') throw new Error(`Unexpected terminal event: ${event._tag}`);
  process.stdout.write(`${JSON.stringify(event.result, undefined, json ? undefined : 2)}\n`);
  if (!json && event.result._tag === 'StatusResult')
    process.stderr.write(versionSkewHint(event.result) ?? '');
  if (unsuccessful(event.result)) process.exitCode = 1;
}

function formatCliError(error: unknown, json: boolean): string {
  const message = error instanceof Error ? error.message : String(error);
  return json ? `${JSON.stringify({ type: 'error', message })}\n` : `${message}\n`;
}

/** Handles the commands that never reach the extension. Returns false for everything else. */
async function runLocalCommand(arguments_: readonly string[]): Promise<boolean> {
  if (requestsHelp(arguments_)) process.stdout.write(HELP);
  else if (['version', '--version'].includes(arguments_[0] ?? ''))
    process.stdout.write(`${version}\n`);
  else if (arguments_[0] === 'update') await update();
  else return false;
  return true;
}

const wantsUpdateNotice = (arguments_: readonly string[]): boolean =>
  process.stderr.isTTY && arguments_[0] !== 'update' && !arguments_.includes('--json');

async function runCli(arguments_: readonly string[], signal?: AbortSignal): Promise<void> {
  const notice = wantsUpdateNotice(arguments_)
    ? updateNotice({ current: version }).catch(() => undefined)
    : undefined;
  try {
    await runCommand(arguments_, signal);
  } finally {
    const text = await notice;
    if (text) process.stderr.write(text);
  }
}

async function runCommand(arguments_: readonly string[], signal?: AbortSignal): Promise<void> {
  if (await runLocalCommand(arguments_)) return;
  const { login, rest } = takeLogin(arguments_);
  const parsed = await parse(rest);
  const printProgress = createProgressPrinter(parsed.json);
  let event = await request(parsed.command, printProgress, { signal, login });
  if (
    parsed.expandAll &&
    event._tag === 'Completed' &&
    (event.result._tag === 'InspectResult' || event.result._tag === 'InstantsInspectResult')
  ) {
    event = await request(expandedExport(parsed.expandAll, event.result), printProgress, {
      signal,
      login,
    });
  }
  printTerminal(event, parsed.json);
}

function expandedExport(
  pending: NonNullable<ParsedCli['expandAll']>,
  inspected: InspectResult | InstantsInspectResult
): Export | InstantsExport {
  if (inspected.items.length === 0) throw new Error('Inspection returned no media items.');
  const operations = inspected.items.map(item =>
    ExportOperation.make({
      operationId: operationId(),
      itemNumber: item.itemNumber,
      mediaIdentity: item.mediaIdentity,
      mode: pending.mode,
    })
  );
  return pending.origin === 'instants'
    ? InstantsExport.make({ operations })
    : Export.make({ sourceUrl: pending.sourceUrl, operations });
}

export function main(): void {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  runCli(process.argv.slice(2), controller.signal).catch(error => {
    process.stderr.write(formatCliError(error, process.argv.includes('--json')));
    process.exitCode = 2;
  });
}

if (import.meta.main) main();
