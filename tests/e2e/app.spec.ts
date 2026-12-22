import type { Page } from '@playwright/test';
import { expect, test } from './app';

const message = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const done = 'Worked for';

test('runs a task: asks for permission, shows the change, takes a review comment and commits', async ({ boss: { page, world } }) => {
  await message(page).fill('Please [write] a file');
  await page.keyboard.press('Enter');
  const prompt = page.getByRole('region', { name: 'Permission request' });
  await expect(prompt).toContainText('hello.txt');
  await prompt.getByRole('button', { name: 'Allow once' }).click();
  await expect(page.getByText(done)).toBeVisible();

  await page.keyboard.press('ControlOrMeta+Shift+D');
  const panel = page.getByRole('complementary', { name: 'Changes' });
  await panel.getByTitle('hello.txt', { exact: true }).click();
  await expect(panel.locator('.diff-line.add')).toHaveCount(2);
  await panel.locator('.diff-line').first().hover();
  await panel.getByLabel('Comment on line 1').click();
  await panel.getByPlaceholder('What should change here?').fill('Say goodbye instead');
  await page.keyboard.press('Enter');
  await panel.getByRole('button', { name: 'Send to the agent' }).click();
  await expect(page.locator('.bubble').last()).toContainText('hello.txt:1');
  await expect(page.getByText(done)).toHaveCount(2);
  const request = world.api.requests.findLast((entry) => entry.path.endsWith('/messages'))!;
  expect(JSON.stringify(request.body)).toContain('Say goodbye instead');

  await panel.getByLabel('Commit message').fill('Add a greeting');
  await panel.getByRole('button', { name: 'Commit all' }).click();
  await expect(panel.getByText('No uncommitted changes')).toBeVisible();
});

test('offers the models of all engines and switches between them in one session', async ({ boss: { page } }) => {
  await message(page).fill('Hello');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Hello from the fake model')).toBeVisible();
  await expect(page.getByText(done)).toBeVisible();

  const model = page.getByRole('button', { name: /^Model/ });
  await model.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('group')).toHaveCount(3);
  await menu.getByRole('menuitem', { name: 'Gemini Flash' }).click();
  await expect(model).toContainText('Gemini Flash');
  await page.getByRole('button', { name: /^Effort/ }).click();
  await page.getByRole('menuitem', { name: 'High' }).click();
  await message(page).fill('Go on');
  await page.keyboard.press('Enter');
  await expect(page.getByText('gemini-flash/high/default with the earlier conversation')).toBeVisible();
});

test('queues messages for an engine that takes them only between turns', async ({ boss: { page } }) => {
  await page.getByRole('button', { name: /^Model/ }).click();
  await page.getByRole('menuitem', { name: 'Gemini Pro' }).click();
  await message(page).fill('Go [slow]');
  await page.keyboard.press('Enter');
  await expect(page.getByText('word word')).toBeVisible();
  await message(page).fill('Then this');
  await page.keyboard.press('Enter');
  await expect(page.locator('.queue')).toContainText('Then this');
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.locator('.queue')).toHaveCount(0);
  await expect(page.getByText('gemini-pro/medium/default')).toBeVisible();
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
});

test('Escape stops the agent', async ({ boss: { page } }) => {
  await message(page).fill('Go [slow]');
  await page.keyboard.press('Enter');
  await expect(page.getByText('word word')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
});

test('works in a worktree and keeps the project untouched', async ({ boss: { page, world } }) => {
  const { existsSync } = await import('node:fs');
  await page.getByRole('switch', { name: 'Use a worktree' }).click();
  await page.getByRole('button', { name: /^Permission mode/ }).click();
  await page.getByRole('menuitem', { name: 'Accept edits' }).click();
  await message(page).fill('Please [write] it');
  await page.keyboard.press('Enter');
  await expect(page.getByText(done)).toBeVisible();
  await expect(page.locator('.titlebar')).toContainText('the-boss/please-write-it-');
  expect(existsSync(`${world.project}/hello.txt`)).toBe(false);
  await page.locator('.session').hover();
  await page.getByRole('button', { name: 'Session options' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(page.getByRole('dialog')).toContainText('uncommitted changes');
  await page.getByRole('button', { name: 'Delete changes and archive' }).click();
  await expect(page.getByText('Your sessions show up here')).toBeVisible();
});

test('answers a question and approves a plan', async ({ boss: { page } }) => {
  await message(page).fill('[ask] me');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: /Blue/ }).click();
  await page.getByRole('button', { name: 'Send answers' }).click();
  await expect(page.getByText(done)).toBeVisible();

  await page.getByRole('button', { name: /^Permission mode/ }).click();
  await page.getByRole('menuitem', { name: 'Plan mode' }).click();
  await message(page).fill('Make a [plan]');
  await page.keyboard.press('Enter');
  await expect(page.locator('.plan')).toContainText('Check it');
  await page.getByRole('button', { name: 'Approve and accept edits' }).click();
  await expect(page.getByRole('button', { name: /^Permission mode/ })).toContainText('Accept edits');
});

test('completes files and commands while typing', async ({ boss: { page } }) => {
  const box = message(page);
  await box.pressSequentially('Look at @gre');
  await page.getByRole('option', { name: 'src/greet.ts' }).waitFor();
  await page.keyboard.press('Tab');
  await expect(box).toHaveValue('Look at @src/greet.ts ');
  await page.keyboard.press('Enter');
  await expect(page.getByText(done)).toBeVisible();
  await box.pressSequentially('/comp');
  await page.getByRole('option', { name: /\/compact/ }).waitFor();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option')).toHaveCount(0);
});

test('has a terminal, a file editor and a browser', async ({ boss: { page, world } }) => {
  const { readFileSync } = await import('node:fs');
  await page.keyboard.press('Control+`');
  await page.locator('.term .xterm-helper-textarea').waitFor({ state: 'attached' });
  await expect(page.locator('.term .xterm-rows')).toContainText(/[$#%>]/);
  await page.keyboard.type('echo term-$((40+2)); pwd');
  await expect(page.locator('.term .xterm-rows')).toContainText('pwd');
  await page.keyboard.press('Enter');
  await expect(page.locator('.term')).toContainText('term-42');
  await expect(page.locator('.term')).toContainText('demo-app');

  // The panel works before there is a session too.
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name: 'Files', exact: true }).click();
  await panel.getByRole('button', { name: 'README.md' }).click();
  await panel.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('More text');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved')).toBeVisible();
  expect(readFileSync(`${world.project}/README.md`, 'utf8')).toContain('More text');

  await panel.getByRole('button', { name: 'Browser', exact: true }).click();
  await panel.getByLabel('Address').fill(world.api.url);
  await page.keyboard.press('Enter');
  await expect(panel.locator('webview')).toHaveAttribute('src', world.api.url);
  await expect.poll(() => world.api.requests.some((entry) => entry.path === '/')).toBe(true);
});

test('a side chat stays out of the session', async ({ boss: { page } }) => {
  await message(page).fill('Main topic');
  await page.keyboard.press('Enter');
  await expect(page.getByText(done)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+;');
  await page.getByLabel('Side question').fill('What was that?');
  await page.keyboard.press('Enter');
  const side = page.getByRole('complementary', { name: 'Side chat' });
  await expect(side).toContainText('I have read the earlier conversation');
  await expect(page.locator('.session')).toHaveCount(1);
  await side.getByRole('button', { name: 'End side chat' }).click();
  await expect(side).toHaveCount(0);
});

test('keeps sessions after a restart, and can rename, search, archive and delete them', async ({ boss }) => {
  let { page } = boss;
  await message(page).fill('First task');
  await page.keyboard.press('Enter');
  await expect(page.getByText(done)).toBeVisible();
  await page.locator('.session').hover();
  await page.getByRole('button', { name: 'Session options' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Session name').fill('Better name');
  await page.keyboard.press('Enter');
  await expect(page.locator('.session')).toContainText('Better name');

  page = await boss.restart();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByLabel('Search sessions and actions').fill('better');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Hello from the fake model')).toBeVisible();
  await message(page).fill('Second message');
  await page.keyboard.press('Enter');
  await expect(page.getByText(done)).toHaveCount(2);
  const request = boss.world.api.requests.findLast((entry) => entry.path.endsWith('/messages'))!;
  expect(JSON.stringify(request.body.messages)).toContain('First task');

  await page.locator('.session').hover();
  await page.getByRole('button', { name: 'Session options' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.session')).toHaveCount(0);
});

test('continues a conversation from a command-line tool', async ({ boss: { page } }) => {
  await page.getByRole('button', { name: 'Continue from a CLI' }).click();
  await page.getByRole('dialog').getByText('An old session').click();
  await expect(page.getByText('An old answer')).toBeVisible();
  await message(page).fill('Go on');
  await page.keyboard.press('Enter');
  await expect(page.getByText('gemini-pro/medium/default')).toBeVisible();
});

test('settings show the engines and change the theme', async ({ boss: { page } }) => {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('dialog').getByRole('button', { name: 'Engines' }).click();
  await expect(page.locator('.engine')).toHaveCount(3);
  await expect(page.locator('.engine').first()).toContainText('Version 2.');
  await page.getByRole('dialog').getByRole('button', { name: 'Usage' }).click();
  await expect(page.getByText('Nothing to show')).toBeVisible();
});
