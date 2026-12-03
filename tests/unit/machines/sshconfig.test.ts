import { describe, expect, test } from 'vitest';
import { parseSshConfig } from '../../../src/main/machines/sshconfig';
import fs from 'node:fs';
import path from 'node:path';

describe('parseSshConfig', () => {
  test('returns hosts from fixture with correct defaultEnabled values and profiles', () => {
    const fixturePath = path.join(__dirname, '../../fixtures/ssh_config');
    const fixtureText = fs.readFileSync(fixturePath, 'utf-8');
    const result = parseSshConfig(fixtureText);

    // Should include these hosts with defaultEnabled: true
    expect(result).toContainEqual({ host: 'cutlass', defaultEnabled: true, awsProfile: 'dev-profile', awsRegion: 'us-west-2', cloud: 'aws' });
    expect(result).toContainEqual({ host: 'claymore', defaultEnabled: true, awsProfile: 'dev-profile', awsRegion: 'us-west-2', cloud: 'aws' });
    expect(result).toContainEqual({ host: 'stretch-dev', defaultEnabled: true, awsProfile: 'dev-profile', awsRegion: 'us-west-2', cloud: 'aws' });
    expect(result).toContainEqual({ host: 'stretch-ws', defaultEnabled: true, awsProfile: 'dev-profile', awsRegion: 'us-west-2', cloud: 'aws' });

    // Should include this host with defaultEnabled: true and no profile
    expect(result).toContainEqual({ host: 'ftp.example.com', defaultEnabled: true });

    // Should have exactly 5 hosts
    expect(result).toHaveLength(5);

    // Should NOT include these hosts
    const hosts = result.map((r) => r.host);
    expect(hosts).not.toContain('*');
    expect(hosts).not.toContain('github.com');
    expect(hosts).not.toContain('bitbucket.org');
    expect(hosts).not.toContain('someone.github.com');
    expect(hosts).not.toContain('work.github.com');
    expect(hosts).not.toContain('personal.github.com');
  });

  test('excludes wildcard patterns', () => {
    const config = `
Host *
  AddKeysToAgent yes

Host web-*
  User ubuntu

Host db?.example.com
  User admin

Host !proxy.example.com
  User root
    `;
    const result = parseSshConfig(config);
    expect(result).toHaveLength(0);
  });

  test('excludes hosts with User git', () => {
    const config = `
Host github.example.com
  HostName github.example.com
  User git

Host myserver.example.com
  User ubuntu
    `;
    const result = parseSshConfig(config);
    expect(result).toHaveLength(1);
    expect(result[0].host).toBe('myserver.example.com');
  });

  test('excludes known code hosts', () => {
    const config = `
Host github.com
  User someone

Host gitlab.com
  User someone

Host bitbucket.org
  User someone

Host ssh.dev.azure.com
  User someone

Host vs-ssh.visualstudio.com
  User someone

Host api.github.com
  User someone

Host internal.github.com
  User someone

Host good.example.com
  User someone
    `;
    const result = parseSshConfig(config);
    expect(result).toHaveLength(1);
    expect(result[0].host).toBe('good.example.com');
  });

  test('handles multi-name Host lines', () => {
    const config = `
Host server1 server2 server3
  HostName example.com
  User ubuntu
    `;
    const result = parseSshConfig(config);
    expect(result).toHaveLength(3);
    expect(result.map((r) => r.host)).toEqual(['server1', 'server2', 'server3']);
  });

  test('parses AWS profile and region from various ProxyCommand formats', () => {
    const config = `
Host host1
  ProxyCommand aws ssm start-session --target %h --profile dev-profile --region us-east-1

Host host2
  ProxyCommand sh -c "aws ssm start-session --profile prod-profile --region eu-west-1 --target %h"

Host host3
  ProxyCommand sh -c "AWS_PROFILE=staging-profile AWS_REGION=ap-southeast-1 aws ssm start-session --target %h"

Host host4
  ProxyCommand aws ssm start-session --target %h

Host host5
  HostName example.com
    `;
    const result = parseSshConfig(config);

    expect(result.find((r) => r.host === 'host1')).toEqual({
      host: 'host1',
      defaultEnabled: true,
      awsProfile: 'dev-profile',
      awsRegion: 'us-east-1',
      cloud: 'aws'
    });

    expect(result.find((r) => r.host === 'host2')).toEqual({
      host: 'host2',
      defaultEnabled: true,
      awsProfile: 'prod-profile',
      awsRegion: 'eu-west-1',
      cloud: 'aws'
    });

    expect(result.find((r) => r.host === 'host3')).toEqual({
      host: 'host3',
      defaultEnabled: true,
      awsProfile: 'staging-profile',
      awsRegion: 'ap-southeast-1',
      cloud: 'aws'
    });

    expect(result.find((r) => r.host === 'host4')).toEqual({
      host: 'host4',
      defaultEnabled: true,
      cloud: 'aws'
    });

    expect(result.find((r) => r.host === 'host5')).toEqual({
      host: 'host5',
      defaultEnabled: true
    });
  });

  test('keywords are case-insensitive, as ssh reads them', () => {
    const config = `
host gh-alias
  hostname github.com

Host lab
  user git

HOST box
  proxycommand aws ssm start-session --target %h --profile dev-profile --region us-east-1
`;
    expect(parseSshConfig(config)).toEqual([{ host: 'box', defaultEnabled: true, awsProfile: 'dev-profile', awsRegion: 'us-east-1', cloud: 'aws' }]);
  });

  test('a Match block ends the host before it', () => {
    const config = `
Host box
  HostName box.example.com

Match host *.example.com
  User git
`;
    expect(parseSshConfig(config)).toEqual([{ host: 'box', defaultEnabled: true }]);
  });

  test('reads the profile from any ProxyCommand, not only one spelled "aws ssm"', () => {
    const config = `
Host box
  ProxyCommand aws --profile dev-profile --region us-east-1 ssm start-session --target %h
`;
    expect(parseSshConfig(config)).toEqual([{ host: 'box', defaultEnabled: true, awsProfile: 'dev-profile', awsRegion: 'us-east-1', cloud: 'aws' }]);
  });

  test('names the cloud the ProxyCommand goes through: AWS, Google Cloud or Azure, and none for plain SSH', () => {
    const config = `
Host ec2
  ProxyCommand /usr/local/bin/aws ssm start-session --target %h
Host ec2-env
  ProxyCommand sh -c "AWS_PROFILE=stretch aws ec2-instance-connect open-tunnel --instance-id %h"
Host gce
  ProxyCommand gcloud compute start-iap-tunnel %h %p --listen-on-stdin --zone us-central1-a
Host vm
  ProxyCommand az network bastion tunnel --name hop --resource-group rg --target-resource-id %h --resource-port %p
Host jump
  ProxyCommand ssh -W %h:%p bastion.example.com
Host aws-named
  HostName aws.example.com
  ProxyCommand ssh -W %h:%p awsjump
Host plain
  HostName example.com
`;
    const cloud = Object.fromEntries(parseSshConfig(config).map((h) => [h.host, h.cloud]));
    expect(cloud).toEqual({ ec2: 'aws', 'ec2-env': 'aws', gce: 'gcp', vm: 'azure', jump: undefined, 'aws-named': undefined, plain: undefined });
  });
});
