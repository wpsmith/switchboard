import { expect, test } from 'vitest';
import { fakeFixture } from '../../src/main/fake-core';

// FakeCore, and with it the inbox:__calls, __notify, __patch and __cli test channels, never runs in a packaged app.
test('SWITCHBOARD_FAKE picks FakeCore only in an unpackaged app', () => {
  expect(fakeFixture({ SWITCHBOARD_FAKE: '/tmp/fixture.json' }, false)).toBe('/tmp/fixture.json');
  expect(fakeFixture({ SWITCHBOARD_FAKE: '/tmp/fixture.json' }, true)).toBeUndefined();
  expect(fakeFixture({ SWITCHBOARD_FAKE: '' }, false)).toBeUndefined();
  expect(fakeFixture({}, false)).toBeUndefined();
});
