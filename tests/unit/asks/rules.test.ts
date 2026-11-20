import { describe, expect, it } from 'vitest';
import { detectByRules, isStatusRequest } from '../../../src/main/asks/rules';

describe('detectByRules', () => {
  it('detects ask with went-ahead cue and options', () => {
    const r = detectByRules("Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.");
    expect(r).toMatchObject({
      isAsk: true,
      wentAheadCue: true,
      blockedCue: false,
      options: ['1025', '2525'],
      question: 'Which SMTP port should it use locally, 1025 or 2525?'
    });
  });

  it('detects ask with went-ahead cue and "I need"', () => {
    expect(detectByRules('I need the staging URL; using the default for now').isAsk).toBe(true);
  });

  it('detects ask with blocked cue', () => {
    expect(detectByRules('Waiting for you to confirm the schema before I continue.')).toMatchObject({
      isAsk: true,
      blockedCue: true
    });
  });

  it('extracts options from text after colon', () => {
    expect(detectByRules("Let me know which key to use: CUT or PCD.").options).toEqual(['CUT', 'PCD']);
  });

  it('does not flag non-ask text', () => {
    expect(detectByRules('Mail tests pass on 1025. Next is the upload size limit.').isAsk).toBe(false);
  });

  it('flags rhetorical questions as asks (lean towards flagging)', () => {
    expect(detectByRules('Should I keep going? (Rhetorical: yes.)').isAsk).toBe(true);
  });

  // Task 22b: whole-phrase options (ruling 29)
  it('extracts whole phrases with spaces as options', () => {
    expect(detectByRules('Should the limit be 10 MB or 25 MB?').options).toEqual(['10 MB', '25 MB']);
  });

  it('preserves single-word options from earlier tests', () => {
    expect(detectByRules('Which SMTP port should it use locally, 1025 or 2525?').options).toEqual(['1025', '2525']);
    expect(detectByRules('Let me know which key to use: CUT or PCD.').options).toEqual(['CUT', 'PCD']);
  });

  it('extracts three whole-phrase options', () => {
    expect(detectByRules('Should I use Postgres, MySQL or SQLite?').options).toEqual(['Postgres', 'MySQL', 'SQLite']);
  });
});

describe('isStatusRequest', () => {
  it('detects status requests', () => {
    for (const t of ['give me an update', 'Status?', 'where are you on the export']) {
      expect(isStatusRequest(t)).toBe(true);
    }
  });

  it('does not flag imperative uses as status requests', () => {
    expect(isStatusRequest('update the README')).toBe(false);
  });
});
