import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Swaps the new bundle in once the app has exited (spec 6.12). Arguments: pid, current bundle, new bundle,
 * where the current one goes (previous.app), and 1 to reopen. Prints what happened, for updates/install.log.
 */
export const INSTALL_SCRIPT = `#!/bin/sh
# Switchboard updater: waits for the app to quit, then swaps in the new bundle.
pid="$1"; app="$2"; new="$3"; prev="$4"; reopen="$5"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
rm -rf "$prev"
if ! mv "$app" "$prev"; then
  [ "$reopen" = 1 ] && open "$app"
  echo "failed: couldn't move the current app aside"
  exit 1
fi
if ! ditto "$new" "$app"; then
  # Move the half copy aside (atomic on the same volume) rather than deleting it in place: a delete that stops part way
  # would leave a folder for the previous app to be moved into, not over.
  aside="$app.failed-$$"
  if [ -e "$app" ] && ! mv "$app" "$aside"; then
    printf 'failed: the copy failed and the half copy at %s could not be moved aside; the previous app is at %s\n' "$app" "$prev"
    exit 1
  fi
  if ! mv "$prev" "$app"; then
    printf 'failed: the copy failed and the previous app could not be moved back; it is at %s\n' "$prev"
    exit 1
  fi
  if ! plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist" >/dev/null 2>&1; then
    printf 'failed: the copy failed, and the app moved back to %s has no readable version\n' "$app"
    exit 1
  fi
  [ "$reopen" = 1 ] && open "$app"
  if [ -e "$aside" ] && ! rm -rf "$aside"; then
    printf 'restored: the copy failed, so the previous app is back; the half copy at %s could not be deleted\n' "$aside"
  else
    echo "restored: the copy failed, so the previous app is back"
  fi
  exit 1
fi
[ "$reopen" = 1 ] && open "$app"
echo "installed"
exit 0
`;

/** The .app around a running executable, or null outside a bundle (a dev run). */
export function bundlePath(exe: string): string | null {
  return /^(.+?\.app)\/Contents\/MacOS\//.exec(exe)?.[1] ?? null;
}

/** Writes the script to `<dataDir>/updates/` and starts it detached; it outlives the app. */
export function runInstall(o: { dataDir: string; pid: number; app: string; next: string; reopen: boolean }): void {
  const dir = path.join(o.dataDir, 'updates');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'install.sh');
  fs.writeFileSync(script, INSTALL_SCRIPT);
  const log = fs.openSync(path.join(dir, 'install.log'), 'w');
  const child = spawn('/bin/sh', [script, String(o.pid), o.app, o.next, path.join(dir, 'previous.app'), o.reopen ? '1' : '0'], {
    detached: true,
    stdio: ['ignore', log, log]
  });
  fs.closeSync(log);
  child.unref();
}
