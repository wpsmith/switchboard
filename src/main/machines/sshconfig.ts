/** A host from ~/.ssh/config that Switchboard can watch, with the AWS profile and region its ProxyCommand names (spec 6.8). */
export interface SshHost {
  host: string;
  defaultEnabled: boolean;
  awsProfile?: string;
  awsRegion?: string;
}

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
    for (const host of names) {
      if (/[*?!]/.test(host) || isCodeHost(host.toLowerCase())) continue;
      results.push({ host, defaultEnabled: true, ...(awsProfile && { awsProfile }), ...(awsRegion && { awsRegion }) });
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
