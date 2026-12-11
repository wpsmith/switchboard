// Points and levels in the Café and Settings → Beta. MOCK: FakeCore. No Testcontainers: nothing external.
import { test, expect, type Page } from '@playwright/test';
import { launchHome, type FakeApp } from './home-fixture';
import { openSettings, fakeCalls, patchSnapshot } from './app';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

test('answering an option in the Café, and one from Home, each add 1 to Today; Mark handled adds nothing', async () => {
  // TODO: implement
  expect(true).toBe(false); // Failing test
});

test('the You panel lists First cup after the first response', async () => {
  // TODO: implement
  expect(true).toBe(false); // Failing test
});

test('a regular's name tag shows its badge by name once points_sessions passes 10 quick responses', async () => {
  // TODO: implement with patchSnapshot points.bySession
  expect(true).toBe(false); // Failing test
});

test('turning beta.cafePoints off hides the tally, the panel button and the badges', async () => {
  // TODO: implement
  expect(true).toBe(false); // Failing test
});

test('after midnight the tally reads nothing answered yet, and no badge is announced twice (Review Focus 5)', async () => {
  // TODO: implement with page.clock past local midnight + patchSnapshot points.today 0
  expect(true).toBe(false); // Failing test
});

test('Reset progress… asks first, then resetPoints is called', async () => {
  // TODO: implement
  expect(true).toBe(false); // Failing test
});

test('earning a badge is announced once in the text equivalent, and nothing sounds or notifies', async () => {
  // TODO: implement
  expect(true).toBe(false); // Failing test
});
