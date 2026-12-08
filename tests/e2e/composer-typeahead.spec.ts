// The composer's typeaheads (spec: composer typeahead): `@` agents, `/` skills and commands, on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for Core and serves FAKE_MENTIONS for every session; tests/unit/mentions/scan.test.ts
// covers the real scan of ~/.claude, a project and plugins.
import { test, expect } from '@playwright/test';
import { fakeCalls, launchFake, openAgent, type FakeApp } from './app';

let f: FakeApp;
test.beforeEach(async () => {
  f = await launchFake();
  await openAgent(f.window, 'claymore-b8');
});
test.afterEach(async () => f?.close());

const box = () => f.window.getByRole('textbox', { name: 'Message claymore-b8' });
const list = () => f.window.locator('.compose').getByRole('listbox');
const sends = async () => (await fakeCalls(f.window)).filter((c) => c.method === 'send');

test('@ picks an agent and / a skill; Enter and Tab pick from the list instead of sending', async () => {
  await box().click();
  await box().pressSequentially('Ask @ag');
  await expect(list()).toHaveAccessibleName('Agents');
  const agent = list().getByRole('option', { name: /@agile-coach/ });
  await expect(agent).toHaveAttribute('aria-selected', 'true');
  await expect(agent).toContainText('user');
  await expect(agent).toContainText('Runs a retro and plans the sprint');
  await expect(box()).toHaveAttribute('aria-activedescendant', (await agent.getAttribute('id'))!);
  await box().press('Enter');
  await expect(list()).toBeHidden();
  await expect(box()).toHaveValue('Ask @agent-agile-coach ');

  await box().pressSequentially('then /sk');
  await expect(list()).toHaveAccessibleName('Skills and commands');
  const options = list().getByRole('option');
  await expect(options.first()).toContainText('/skill-writer');
  await expect(options.first()).toContainText('skill · user');
  await expect(options.nth(1)).toContainText('/toolkit:sketch'); // a plugin one matches by its part after "toolkit:"
  await expect(options.nth(1)).toContainText('plugin · toolkit');
  await box().press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await box().press('ArrowUp');
  await box().press('Tab');
  await expect(box()).toHaveValue('Ask @agent-agile-coach then /skill-writer ');
  await expect(box()).toBeFocused();
  expect(await sends()).toEqual([]); // Enter picked; nothing was sent

  await box().press('Enter'); // the list is shut: Enter sends
  await expect.poll(sends).toEqual([{ method: 'send', args: [expect.any(String), 'Ask @agent-agile-coach then /skill-writer '] }]);
});

test('Esc closes the list, and it stays shut for that word; text that is no mention opens nothing', async () => {
  await box().click();
  await box().pressSequentially('/de');
  await expect(list().getByRole('option')).toHaveCount(1);
  await expect(list()).toContainText('command · project');
  await box().press('Escape');
  await expect(list()).toBeHidden();
  await box().pressSequentially('p');
  await expect(list()).toBeHidden();
  await box().fill('');
  await box().pressSequentially('mail me@ag or see src/sk');
  await expect(list()).toBeHidden();
});
