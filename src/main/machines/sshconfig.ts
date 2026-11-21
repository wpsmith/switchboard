/**
 * Parses SSH config text and returns hosts suitable for Switchboard machine monitoring.
 * Excludes wildcards, git user hosts, and code hosting services.
 * Parses AWS profile and region from ProxyCommand when present.
 */
export interface SshHost {
  host: string;
  defaultEnabled: boolean;
  awsProfile?: string;
  awsRegion?: string;
}

export function parseSshConfig(text: string): SshHost[] {
  const lines = text.split('\n');
  const results: SshHost[] = [];

  const codeHosts = new Set([
    'github.com',
    'gitlab.com',
    'bitbucket.org',
    'ssh.dev.azure.com',
    'vs-ssh.visualstudio.com'
  ]);

  let currentHosts: string[] = [];
  let currentUser: string | null = null;
  let currentHostName: string | null = null;
  let hasAwsSsmProxy = false;
  let awsProfile: string | undefined;
  let awsRegion: string | undefined;

  const saveCurrentHosts = () => {
    if (currentHosts.length === 0) return;

    for (const host of currentHosts) {
      // Skip wildcards
      if (host.includes('*') || host.includes('?') || host.includes('!')) {
        continue;
      }

      // Skip hosts with User git
      if (currentUser === 'git') {
        continue;
      }

      // Skip known code hosts
      if (codeHosts.has(host) || codeHosts.has(currentHostName || '')) {
        continue;
      }

      // Skip hosts ending in .github.com
      if (host.endsWith('.github.com') || (currentHostName && currentHostName.endsWith('.github.com'))) {
        continue;
      }

      const result: SshHost = {
        host,
        defaultEnabled: true
      };

      if (awsProfile) result.awsProfile = awsProfile;
      if (awsRegion) result.awsRegion = awsRegion;

      results.push(result);
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();

    // Skip comments and empty lines
    if (trimmed.startsWith('#') || trimmed === '') {
      continue;
    }

    // Check for Host directive
    const hostMatch = trimmed.match(/^Host\s+(.+)$/);
    if (hostMatch) {
      // Save previous hosts
      saveCurrentHosts();

      // Start new hosts (may be multiple names)
      currentHosts = hostMatch[1].split(/\s+/);
      currentUser = null;
      currentHostName = null;
      hasAwsSsmProxy = false;
      awsProfile = undefined;
      awsRegion = undefined;
      continue;
    }

    // Check for User directive
    const userMatch = trimmed.match(/^User\s+(\S+)/);
    if (userMatch) {
      currentUser = userMatch[1];
      continue;
    }

    // Check for HostName directive
    const hostNameMatch = trimmed.match(/^HostName\s+(\S+)/);
    if (hostNameMatch) {
      currentHostName = hostNameMatch[1];
      continue;
    }

    // Check for ProxyCommand with aws ssm
    if (trimmed.startsWith('ProxyCommand') && trimmed.includes('aws ssm')) {
      hasAwsSsmProxy = true;

      // Parse AWS profile and region from various forms
      // --profile <profile>
      const profileMatch = trimmed.match(/--profile\s+(\S+)/);
      if (profileMatch) {
        awsProfile = profileMatch[1].replace(/["']$/, ''); // Remove trailing quotes
      }

      // AWS_PROFILE=<profile>
      const envProfileMatch = trimmed.match(/AWS_PROFILE=(\S+)/);
      if (envProfileMatch) {
        awsProfile = envProfileMatch[1].replace(/["']$/, '');
      }

      // --region <region>
      const regionMatch = trimmed.match(/--region\s+(\S+)/);
      if (regionMatch) {
        awsRegion = regionMatch[1].replace(/["']$/, ''); // Remove trailing quotes
      }

      // AWS_REGION=<region>
      const envRegionMatch = trimmed.match(/AWS_REGION=(\S+)/);
      if (envRegionMatch) {
        awsRegion = envRegionMatch[1].replace(/["']$/, '');
      }

      continue;
    }
  }

  // Don't forget the last hosts
  saveCurrentHosts();

  return results;
}
