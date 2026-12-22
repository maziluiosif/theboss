import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import type { Settings } from '../../src/shared/types';
import { world, type World } from '../fakes/setup';

export { expect };

export interface App {
  world: World;
  app: ElectronApplication;
  page: Page;
  restart(): Promise<Page>;
}

export const test = base.extend<{ boss: App; settings: Partial<Settings> }>({
  settings: [{}, { option: true }],
  boss: async ({ settings }, use) => {
    const here = await world();
    const data = join(here.home, 'data');
    mkdirSync(data);
    writeFileSync(join(data, 'settings.json'), JSON.stringify({
      theme: 'light', projects: [here.project], last: { project: here.project, engine: 'claude', mode: 'ask', worktree: false }, ...settings,
    }));
    const launch = () => _electron.launch({
      // Chromium's own sandbox does not start for the root user, which containers run as.
      args: ['.', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
      env: { ...here.env, THE_BOSS_DATA: data },
    });
    const boss = { world: here } as App;
    const errors: Error[] = [];
    const open = async () => {
      boss.app = await launch();
      boss.page = await boss.app.firstWindow();
      boss.page.on('pageerror', (error) => errors.push(error));
      await boss.page.getByRole('navigation', { name: 'Sessions' }).waitFor();
      return boss.page;
    };
    boss.restart = async () => {
      await boss.app.close();
      return open();
    };
    await open();
    await use(boss);
    await boss.app.close();
    await here.api.close();
    expect(errors).toEqual([]);
  },
});
