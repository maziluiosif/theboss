import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

type Json = Record<string, unknown>;

export class RpcError extends Error {
  constructor(message: string, readonly code: number, readonly data?: unknown) {
    super(message);
  }
}

export interface RpcOptions {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** Codex leaves the "jsonrpc" member out of its messages. */
  header: boolean;
  onNotification(method: string, params: never): void;
  /** Answers a request from the peer. */
  onRequest(method: string, params: never, id: string): Promise<unknown>;
  onExit(reason: string): void;
}

/** JSON-RPC over a child process, one message per line. */
export class RpcProcess {
  private child: ChildProcessWithoutNullStreams;
  private next = 1;
  private pending = new Map<number, { resolve(value: never): void; reject(error: Error): void }>();
  private stderr = '';
  private closed = false;

  constructor(private options: RpcOptions) {
    this.child = spawn(options.file, options.args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: 'pipe',
    });
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    this.child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line) this.receive(line);
      }
    });
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });
    this.child.stdin.on('error', () => {});
    this.child.on('error', (error) => this.finish(error.message));
    this.child.on('close', (code) => {
      this.finish(this.stderr.trim().split('\n').slice(-3).join('\n') || `The process ended with code ${code}`);
    });
  }

  get alive(): boolean {
    return !this.closed;
  }

  /** Without a timeout it waits for as long as it takes, as a turn can last for hours. */
  request<T = Json>(method: string, params: unknown, timeout?: number): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The engine process is not running'));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
      if (!timeout) return;
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`No answer to ${method} in ${timeout / 1000} seconds`));
      }, timeout).unref();
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  kill(): void {
    this.child.kill();
  }

  private write(message: Json): void {
    if (this.closed) return;
    this.child.stdin.write(`${JSON.stringify(this.options.header ? { jsonrpc: '2.0', ...message } : message)}\n`);
  }

  private receive(line: string): void {
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      return; // Not protocol output.
    }
    if (typeof message.method === 'string') {
      if (message.id === undefined) {
        this.options.onNotification(message.method, (message.params ?? {}) as never);
        return;
      }
      const { id } = message;
      this.options.onRequest(message.method, (message.params ?? {}) as never, String(id)).then(
        (result) => this.write({ id, result: result ?? {} }),
        (error: unknown) =>
          this.write({
            id,
            error: {
              code: error instanceof RpcError ? error.code : -32603,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
      );
      return;
    }
    const waiting = this.pending.get(message.id as number);
    if (!waiting) return;
    this.pending.delete(message.id as number);
    const error = message.error as { message?: string; code?: number; data?: unknown } | undefined;
    if (error) waiting.reject(new RpcError(error.message ?? 'Request failed', error.code ?? 0, error.data));
    else waiting.resolve(message.result as never);
  }

  private finish(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiting of this.pending.values()) waiting.reject(new Error(reason));
    this.pending.clear();
    this.options.onExit(reason);
  }
}
