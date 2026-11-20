/**
 * Parses SSH config text and returns hosts suitable for Switchboard machine monitoring.
 * Excludes wildcards, GitHub aliases, and VCS hosts.
 * Sets defaultEnabled: true for hosts with AWS SSM ProxyCommand.
 */
export function parseSshConfig(text: string): { host: string; defaultEnabled: boolean }[] {
  const lines = text.split('\n');
  const hosts: { host: string; defaultEnabled: boolean }[] = [];

  // Hosts to exclude
  const excludeHosts = new Set([
    '*',
    'github.com',
    'bitbucket.org',
    'dev.azure.com',
    'code.example.com',
    'git.example.org',
    'someone.github.com',
    'work.github.com',
    'personal.github.com'
  ]);

  let currentHost: string | null = null;
  let hasAwsSsmProxy = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Skip comments and empty lines
    if (trimmed.startsWith('#') || trimmed === '') {
      continue;
    }

    // Check for Host directive
    const hostMatch = trimmed.match(/^Host\s+(\S+)/);
    if (hostMatch) {
      // Save previous host if it was valid
      if (currentHost && !excludeHosts.has(currentHost)) {
        hosts.push({ host: currentHost, defaultEnabled: hasAwsSsmProxy });
      }

      // Start new host
      currentHost = hostMatch[1];
      hasAwsSsmProxy = false;
      continue;
    }

    // Check for ProxyCommand with aws ssm
    if (currentHost && trimmed.startsWith('ProxyCommand') && trimmed.includes('aws ssm')) {
      hasAwsSsmProxy = true;
    }
  }

  // Don't forget the last host
  if (currentHost && !excludeHosts.has(currentHost)) {
    hosts.push({ host: currentHost, defaultEnabled: hasAwsSsmProxy });
  }

  return hosts;
}
