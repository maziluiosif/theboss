import { randomUUID } from 'node:crypto';
import { spawn, type IPty } from 'node-pty';
import type { Events } from '@shared/types';
import { userEnv } from './env';

export class Terminals {
  private open = new Map<string, IPty>();

  constructor(private emit: (event: Events['term']) => void) {}

  async start(cwd: string, cols: number, rows: number, command?: string): Promise<string> {
    const env = await userEnv();
    const windows = process.platform === 'win32';
    const shell = windows ? 'powershell.exe' : env.SHELL || '/bin/sh';
    const id = randomUUID();
    // PowerShell does not run what is typed before its prompt is there, so it gets the command as an argument.
    const args = !windows ? ['-l'] : command ? ['-NoExit', '-Command', command] : [];
    const pty = spawn(shell, args, {
      name: 'xterm-256color', cols, rows, cwd, env: { ...env, TERM_PROGRAM: 'the-boss' } as Record<string, string>,
    });
    this.open.set(id, pty);
    pty.onData((data) => this.emit({ id, data }));
    pty.onExit(({ exitCode }) => {
      this.open.delete(id);
      this.emit({ id, exit: exitCode });
    });
    if (command && !windows) pty.write(`${command}\r`);
    return id;
  }

  write(id: string, data: string): void {
    this.open.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.open.get(id)?.resize(Math.max(cols, 2), Math.max(rows, 1));
  }

  close(id: string): void {
    this.open.get(id)?.kill();
    this.open.delete(id);
  }

  dispose(): void {
    for (const id of [...this.open.keys()]) this.close(id);
  }
}
