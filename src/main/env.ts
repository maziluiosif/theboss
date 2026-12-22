import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import type { EngineId } from '@shared/types';

const MARK = '__THE_BOSS_ENV__';
const windows = process.platform === 'win32';

let shellEnv: Promise<NodeJS.ProcessEnv> | undefined;

/**
 * An app started from the Dock or a launcher does not get the PATH and the API keys that the
 * user's shell profile sets, so read them from a login shell once.
 */
export function userEnv(): Promise<NodeJS.ProcessEnv> {
  shellEnv ??= windows || process.env.THE_BOSS_PLAIN_ENV ? Promise.resolve(clean({ ...process.env })) : readShellEnv();
  return shellEnv;
}

function readShellEnv(): Promise<NodeJS.ProcessEnv> {
  const shell = process.env.SHELL || '/bin/sh';
  return new Promise((done) => {
    const child = execFile(
      shell,
      ['-ilc', `echo ${MARK}; /usr/bin/env; echo ${MARK}`],
      { timeout: 8000, maxBuffer: 4 << 20, env: { ...process.env, TERM: 'dumb' } },
      (_error, stdout) => {
        const body = String(stdout).split(MARK)[1];
        const env: NodeJS.ProcessEnv = { ...process.env };
        let key = '';
        for (const line of (body ?? '').split('\n').slice(1, -1)) {
          const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
          if (match) env[(key = match[1])] = match[2];
          else if (key) env[key] += `\n${line}`;
        }
        done(clean(env));
      },
    );
    child.stdin?.end();
  });
}

function clean(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Left over when the app itself is started from inside an agent's terminal.
  delete env.CLAUDECODE;
  delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const extra = windows
    ? [join(homedir(), '.local', 'bin'), join(homedir(), 'AppData', 'Roaming', 'npm'), join(homedir(), 'AppData', 'Local', 'agy', 'bin')]
    : [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const parts = (env[pathKey] ?? '').split(delimiter).filter(Boolean);
  for (const dir of extra) if (!parts.includes(dir)) parts.push(dir);
  env[pathKey] = parts.join(delimiter);
  return env;
}

export function pathDirs(env: NodeJS.ProcessEnv): string[] {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  return key ? (env[key] ?? '').split(delimiter).filter(Boolean) : [];
}

const BINARIES: Record<EngineId, string> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };

/** How to start a program without a shell. */
export interface Launch {
  path: string;
  file: string;
  args: string[];
}

export async function locate(engine: EngineId, override?: string): Promise<Launch | null> {
  const env = await userEnv();
  if (override) return existsSync(override) ? toLaunch(override, env) : null;
  return which(BINARIES[engine], env);
}

export function which(name: string, env: NodeJS.ProcessEnv): Launch | null {
  const suffixes = windows ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of pathDirs(env)) {
    for (const suffix of suffixes) {
      const candidate = join(dir, name + suffix);
      if (isFile(candidate)) return toLaunch(candidate, env);
    }
  }
  return null;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * npm installs commands on Windows as .cmd shims, which can only start through a shell. Read the
 * shim and start its target directly instead.
 */
function toLaunch(path: string, env: NodeJS.ProcessEnv): Launch {
  const extension = extname(path).toLowerCase();
  if (extension !== '.cmd' && extension !== '.bat') return { path, file: path, args: [] };
  const target = shimTarget(readFileSync(path, 'utf8'), dirname(path));
  if (target && /\.[cm]?js$/i.test(target)) {
    return { path: target, file: which('node', env)?.file ?? 'node', args: [target] };
  }
  if (target) return { path: target, file: target, args: [] };
  return { path, file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', path] };
}

export function shimTarget(shim: string, dir: string): string | null {
  const matches = [...shim.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:exe|[cm]?js))"/gi)]
    .map((match) => match[1])
    .filter((target) => !/^node\.exe$/i.test(target));
  const target = matches.at(-1);
  if (!target) return null;
  return isAbsolute(target) ? target : resolve(dir, target.replaceAll('\\', windows ? '\\' : '/'));
}
