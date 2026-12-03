// The AWS CLI helpers' pure parts (aws spec 2). The ones that run the CLI are in tests/integration/aws-cli.int.test.ts.
import { describe, expect, test } from 'vitest';
import { checkProfile, parseLogin, signInNeeded } from '../../../src/main/aws/cli';

describe('checkProfile', () => {
  test.each(['stretch', 'dev.admin', 'me@acme', 'a+b', 'x_1-2'])('accepts %s', (p) => expect(() => checkProfile(p)).not.toThrow());
  test.each(['-x', '--profile', 'a b', 'a;b', '', '$(x)'])('refuses %j', (p) => expect(() => checkProfile(p)).toThrow("That isn't an AWS profile name."));
});

describe('signInNeeded', () => {
  test.each([
    'An error occurred (ExpiredToken) when calling the StartSession operation',
    'Token has expired and refresh failed',
    "Token is expired. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
    "The SSO session associated with this profile has expired. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
    'The SSO session associated with this profile is invalid.',
    'The security token included in the request is expired'
  ])('yes: %s', (t) => expect(signInNeeded(t)).toBe(true));
  test.each(['Connection timed out', 'Throttling: Rate exceeded', 'model does not exist'])('no: %s', (t) => expect(signInNeeded(t)).toBe(false));
});

describe('parseLogin', () => {
  test('device code and page', () => {
    expect(parseLogin('open the following URL:\n\nhttps://device.sso.us-west-2.amazonaws.com/\n\nThen enter the code:\n\nKQWP-RTZD\n')).toEqual({
      code: 'KQWP-RTZD', url: 'https://device.sso.us-west-2.amazonaws.com/'
    });
  });
  test('PKCE: a page, no code', () => {
    expect(parseLogin('open the following URL:\n\nhttps://oidc.us-east-1.amazonaws.com/authorize?response_type=code&client_id=abc\n')).toEqual({
      url: 'https://oidc.us-east-1.amazonaws.com/authorize?response_type=code&client_id=abc'
    });
  });
  test('nothing yet', () => expect(parseLogin('Attempting to automatically open')).toEqual({}));
});

