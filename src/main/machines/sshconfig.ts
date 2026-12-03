import type { Cloud } from '../../shared/types';

/** A host from ~/.ssh/config that Switchboard can watch, with the cloud, AWS profile and region its ProxyCommand names (spec 6.8). */
export interface SshHost {
  host: string;
  defaultEnabled: boolean;
  awsProfile?: string;
  awsRegion?: string;
  cloud?: Cloud;
}

// Each provider's CLI run as a command (`aws ssm`, `/usr/bin/gcloud compute`, `az network bastion`), not a word inside a host name.
const CLI = (name: string) => new RegExp(`(?:^|[\\s"'(;&|/])${name}\\s`);
const CLOUDS: [Cloud, RegExp][] = [['aws', CLI('aws')], ['gcp', CLI('gcloud')], ['azure', CLI('az')]];

/** The cloud a ProxyCommand goes through, from the CLI it runs; an AWS profile or region set in it counts as AWS. */
export const cloudOf = (proxy: string, aws: boolean): Cloud | undefined => (aws ? 'aws' : CLOUDS.find(([, re]) => re.test(proxy))?.[0]);

const CODE_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com']);
const isCodeHost = (h: string) => CODE_HOSTS.has(h) || h.endsWith('.github.com');

/**
 * Every host in the config, minus wildcard patterns and git hosts (User git, or a known code host as HostName or Host).
 * Each is on by default; Settings turn hosts off. ssh's rules: keywords ignore case, `Keyword=value` works,
 * a `Match` block ends the Host block before it, and the first value of a keyword wins.
 */
export function parseSshConfig(text: string): SshHost[] {
  const results: SshHost[] = [];
  let block: { names: string[]; opts: Map<string, string> } | null = null;

  const flush = () => {
    if (!block) return;
    const { names, opts } = block;
    const hostName = (opts.get('hostname') ?? '').toLowerCase();
    if (opts.get('user') === 'git' || isCodeHost(hostName)) return;
    const proxy = opts.get('proxycommand') ?? '';
    const awsProfile = proxy.match(/(?:--profile\s+|AWS_PROFILE=)([\w.@-]+)/)?.[1];
    const awsRegion = proxy.match(/(?:--region\s+|AWS_REGION=)([\w-]+)/)?.[1];
    const cloud = cloudOf(proxy, !!(awsProfile || awsRegion));
    for (const host of names) {
      if (/[*?!]/.test(host) || isCodeHost(host.toLowerCase())) continue;
      results.push({ host, defaultEnabled: true, ...(awsProfile && { awsProfile }), ...(awsRegion && { awsRegion }), ...(cloud && { cloud }) });
    }
  };

  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\w+)\s*(?:=\s*|\s+)(.*)$/);
    if (!m || line.trim().startsWith('#')) continue;
    const key = m[1].toLowerCase();
    if (key === 'host' || key === 'match') {
      flush();
      block = key === 'host' ? { names: m[2].trim().split(/\s+/), opts: new Map() } : null;
    } else if (block && !block.opts.has(key)) {
      block.opts.set(key, m[2].trim());
    }
  }
  flush();
  return results;
}
