import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fakeApi, type FakeApi } from './api';

export interface World {
  api: FakeApi;
  home: string;
  project: string;
  env: Record<string, string>;
}

/** A home folder, a git project and engine settings that all point at the fake services. */
export async function world(): Promise<World> {
  const api = await fakeApi();
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'the-boss-test-')));
  const home = join(root, 'home');
  const project = join(root, 'demo-app');
  const bin = join(root, 'bin');
  for (const dir of [home, project, bin, join(home, '.codex'), join(home, '.claude'), join(project, 'src')]) mkdirSync(dir, { recursive: true });

  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: project, stdio: 'pipe' });
  git('init', '-b', 'main');
  writeFileSync(join(project, 'src/greet.ts'), "export function greet(name: string) {\n  return 'Hello ' + name;\n}\n");
  writeFileSync(join(project, 'README.md'), '# Demo\n');
  git('add', '-A');
  git('commit', '-m', 'Start');

  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n');

  const agy = resolve('tests/fakes/agy.mjs');
  if (process.platform === 'win32') writeFileSync(join(bin, 'agy.cmd'), `@"%~dp0\\node.exe" "%dp0%\\${agy}" %*`);
  else {
    chmodSync(agy, 0o755);
    symlinkSync(agy, join(bin, 'agy'));
  }
  writeFileSync(join(home, '.codex/config.toml'), [
    'model = "gpt-5.5"', 'model_provider = "fake"', '[model_providers.fake]', 'name = "Fake"', `base_url = "${api.url}/v1"`,
    'wire_api = "responses"', 'requires_openai_auth = false', `[projects.${JSON.stringify(project)}]`, 'trust_level = "trusted"', '[windows]', 'sandbox = "unelevated"', '',
  ].join('\n'));

  const windows = process.platform === 'win32';
  // PowerShell needs most of what Windows sets. Elsewhere a few variables are enough.
  const keep = windows ? Object.keys(process.env) : ['PATH', 'LANG', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'];
  const env = Object.fromEntries(keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : [])));
  const path = keep.find((name) => name.toUpperCase() === 'PATH')!;
  env[path] = [bin, env[path]].join(delimiter);
  Object.assign(env, {
    HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'), SHELL: '/bin/bash',
    ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'test-key', THE_BOSS_PLAIN_ENV: '1', DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  });
  return { api, home, project, env };
}
