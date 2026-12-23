// Minimal Node typings for the worker so `tsc` works without installing @types/node.
declare module 'node:child_process' {
  export interface ExecFileOptions {
    timeout?: number;
    maxBuffer?: number;
    windowsHide?: boolean;
    encoding?: 'utf8';
    env?: Record<string, string>;
    signal?: AbortSignal;
  }

  export interface ExecFileError extends Error {
    code?: number | string;
    signal?: string | null;
    killed?: boolean;
  }

  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileError | null, stdout: string, stderr: string) => void
  ): void;

  export interface ReadableStreamLike {
    setEncoding(encoding: 'utf8'): void;
    on(event: string, listener: (...args: any[]) => void): void;
  }

  export interface WritableStreamLike {
    write(chunk: string): boolean;
    end(): void;
    destroy(): void;
    on(event: string, listener: (...args: any[]) => void): void;
  }

  export interface ChildProcessLike {
    stdout: ReadableStreamLike | null;
    stderr: ReadableStreamLike | null;
    stdin: WritableStreamLike | null;
    killed: boolean;
    exitCode: number | null;
    kill(signal?: string): boolean;
    once(event: string, listener: (...args: any[]) => void): void;
    on(event: string, listener: (...args: any[]) => void): void;
  }

  export function spawn(
    command: string,
    args: readonly string[],
    options?: {
      windowsHide?: boolean;
      stdio?: readonly ('pipe' | 'ignore' | 'inherit')[];
      env?: Record<string, string>;
    }
  ): ChildProcessLike;
}

declare module 'node:os' {
  export interface CpuInfo {
    times: {
      user: number;
      nice: number;
      sys: number;
      idle: number;
      irq: number;
    };
  }

  export function cpus(): CpuInfo[];
  export function totalmem(): number;
  export function freemem(): number;
}

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function existsSync(path: string): boolean;
}

declare module 'node:path' {
  export function dirname(path: string): string;
  export function join(...parts: string[]): string;
}

declare module 'node:net' {
  export function isIP(input: string): number;
}

declare const process: {
  env: Record<string, string | undefined>;
  platform: string;
  execPath: string;
};
