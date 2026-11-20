import { describe, expect, test } from 'vitest';
import { parseSshConfig } from '../../../src/main/machines/sshconfig';
import fs from 'node:fs';
import path from 'node:path';

describe('parseSshConfig', () => {
  test('returns hosts from fixture with correct defaultEnabled values', () => {
    const fixturePath = path.join(__dirname, '../../fixtures/ssh_config');
    const fixtureText = fs.readFileSync(fixturePath, 'utf-8');
    const result = parseSshConfig(fixtureText);

    // Should include these hosts with defaultEnabled: true
    expect(result).toContainEqual({ host: 'cutlass', defaultEnabled: true });
    expect(result).toContainEqual({ host: 'claymore', defaultEnabled: true });
    expect(result).toContainEqual({ host: 'stretch-dev', defaultEnabled: true });
    expect(result).toContainEqual({ host: 'stretch-ws', defaultEnabled: true });

    // Should include this host with defaultEnabled: false
    expect(result).toContainEqual({ host: 'ftp.example.net', defaultEnabled: false });

    // Should have exactly 5 hosts
    expect(result).toHaveLength(5);

    // Should NOT include these hosts
    const hosts = result.map((r) => r.host);
    expect(hosts).not.toContain('*');
    expect(hosts).not.toContain('github.com');
    expect(hosts).not.toContain('bitbucket.org');
    expect(hosts).not.toContain('dev.azure.com');
    expect(hosts).not.toContain('code.example.com');
    expect(hosts).not.toContain('git.example.org');
    expect(hosts).not.toContain('someone.github.com');
    expect(hosts).not.toContain('work.github.com');
    expect(hosts).not.toContain('personal.github.com');
  });
});
