import type { OperationId, RequestId } from '../download/contracts.ts';
type WorkerRequest = {
  readonly _tag?: string;
  readonly requestId?: RequestId;
  readonly operationId?: OperationId;
  readonly useCachedInput?: boolean;
  readonly transcode?: boolean;
  readonly rotation?: 90 | 180 | 270;
};

class MemoryFileHandle {
  constructor(
    readonly name: string,
    private readonly files: Map<string, BlobPart[]>
  ) {}

  getFile(): Promise<File> {
    return Promise.resolve(new File(this.files.get(this.name) ?? [], this.name));
  }

  createWritable() {
    return Promise.resolve({
      write: (chunk: BlobPart) => {
        this.files.set(this.name, [chunk]);
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    });
  }
}

type LockUse<T> = (lock: { name: string } | null) => Promise<T>;

export function createMemoryLocks() {
  const queues = new Map<string, (() => void)[]>();
  const held = new Set<() => void>();
  const acquire = (name: string, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const queue = queues.get(name);
      if (!queue) {
        queues.set(name, []);
        resolve();
        return;
      }
      queue.push(resolve);
      signal?.addEventListener('abort', () => {
        const index = queue.indexOf(resolve);
        if (index < 0) return;
        queue.splice(index, 1);
        reject(signal.reason);
      });
    });
  const release = (name: string) => {
    const next = queues.get(name)?.shift();
    if (next) next();
    else queues.delete(name);
  };
  const hold = (name: string) => {
    const free = () => {
      if (held.delete(free)) release(name);
    };
    held.add(free);
    return free;
  };
  return {
    closeHolders: () => held.forEach(free => free()),
    async request<T>(
      name: string,
      ...args: [LockUse<T>] | [{ ifAvailable?: boolean; signal?: AbortSignal }, LockUse<T>]
    ): Promise<T> {
      const [options, use] = args.length === 1 ? [{}, args[0]] : args;
      if (options.ifAvailable && queues.has(name)) return use(null);
      await acquire(name, options.signal);
      const free = hold(name);
      try {
        return await use({ name });
      } finally {
        free();
      }
    },
  };
}

export function createMemoryDirectory() {
  const files = new Map<string, BlobPart[]>();
  const locked = new Set<string>();
  const directory = {
    files,
    locked,
    getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create)
        return Promise.reject(new DOMException('Missing file', 'NotFoundError'));
      if (!files.has(name)) files.set(name, []);
      return Promise.resolve(new MemoryFileHandle(name, files));
    },
    removeEntry(name: string) {
      if (locked.has(name))
        return Promise.reject(new DOMException('File is locked', 'NoModificationAllowedError'));
      if (!files.delete(name))
        return Promise.reject(new DOMException('Missing file', 'NotFoundError'));
      return Promise.resolve();
    },
    async *entries(): AsyncIterableIterator<[string, MemoryFileHandle]> {
      for (const name of files.keys()) yield [name, new MemoryFileHandle(name, files)];
    },
  };
  return { ...directory, getDirectoryHandle: () => Promise.resolve(directory) };
}

function createWorker() {
  const messageListeners: ((event: MessageEvent) => void)[] = [];
  const requests: WorkerRequest[] = [];
  const worker = {
    requests,
    terminated: false,
    onRequest: (_request: WorkerRequest) => {},
    addEventListener(type: string, listener: EventListener) {
      if (type === 'message') messageListeners.push(listener);
    },
    postMessage(request: WorkerRequest) {
      worker.requests.push(request);
      worker.onRequest(request);
    },
    terminate() {
      worker.terminated = true;
    },
    respond(response: unknown) {
      queueMicrotask(() => {
        const event = new MessageEvent('message', { data: response });
        for (const listener of messageListeners) listener(event);
      });
    },
  };
  return worker;
}

const WorkerAdapter = class {
  constructor() {
    const worker = createWorker();
    workerAdapter.instance = worker;
    workerAdapter.onCreate(worker);
    return worker;
  }
};
export const workerAdapter: {
  instance: ReturnType<typeof createWorker> | undefined;
  onCreate: (worker: ReturnType<typeof createWorker>) => void;
  Worker: typeof WorkerAdapter;
} = {
  instance: undefined,
  onCreate: () => {},
  Worker: WorkerAdapter,
};
