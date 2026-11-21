// The New session form's Settings choices (spec 6.10). No node imports: the renderer uses these too.

/**
 * The ~/.claude settings files offered besides the default: `settings<something>.json`, sorted. Leaves out
 * settings.json (the default, no flag), settings.local.json, Switchboard's backups and anything not ending in .json.
 */
export function settingsFileNames(names: string[]): string[] {
  return names
    .filter((n) => /^settings.+\.json$/.test(n) && n !== 'settings.local.json' && !n.includes('switchboard-backup'))
    .sort((a, b) => a.localeCompare(b));
}

/** The remembered file if it's still among `files`; otherwise the default (''), with a note when one was remembered. */
export function chosenSettings(remembered: string | undefined, files: string[]): { file: string; note?: string } {
  if (!remembered || files.includes(remembered)) return { file: remembered ?? '' };
  return { file: '', note: `${remembered.split('/').pop()} is no longer in ~/.claude, so this uses settings.json.` };
}
