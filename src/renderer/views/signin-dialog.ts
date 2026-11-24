/**
 * Sign-in dialog (spec 6.8): offers to run 'aws sso login' for a signed-out machine,
 * or copy the command so the user can run it themselves.
 */
import { registerView, snapshot } from '../router';
import { esc } from '../format';
import type { View } from '../router';

/** The command signing in runs for a machine's AWS profile; Focus's sign-in card shows it too. */
export const ssoCommand = (profile: string | undefined): string => (profile ? `aws sso login --profile ${profile}` : 'aws sso login');

registerView('signin', (root, v: View) => {
  if (v.kind !== 'signin') return;

  if (root.querySelector('#run-signin')) return; // drawn once per visit, so a Snapshot redraw keeps the status line
  const machine = v.machine;
  const m = snapshot().machines.find((x) => x.id === machine);
  const profile = m?.awsProfile;
  const command = ssoCommand(profile);

  root.innerHTML = `<div class="head">
      <div class="ttl">
        <span class="name">Sign in to AWS</span>
        <span class="path">AWS sign-in for ${esc(machine)} has expired</span>
      </div>
    </div>
    <div style="padding: 18px">
      <p>Run this command to sign in again:</p>
      <pre class="mono" style="background: var(--tint); padding: 10px; border-radius: 6px; margin: 12px 0">${esc(command)}</pre>
      <div style="display: flex; gap: 10px; margin-top: 18px">
        <button class="send" id="run-signin">Run it</button>
        <button id="copy-signin">I'll run it myself</button>
      </div>
      <p id="signin-status" role="status"></p>
    </div>`;

  const say = (text: string): void => {
    const el = root.querySelector('#signin-status');
    if (el) el.textContent = text;
  };
  const act = async (mode: 'run' | 'copy'): Promise<void> => {
    say(mode === 'run' ? 'Running it. Finish signing in in your browser.' : '');
    try {
      await window.inbox.signIn(machine, mode);
      say(mode === 'run' ? 'aws sso login finished.' : "Copied. Run it in Terminal, then click I've signed in.");
    } catch (err) {
      say(String(err));
    }
  };

  root.querySelector('#run-signin')!.addEventListener('click', () => void act('run'));
  root.querySelector('#copy-signin')!.addEventListener('click', () => void act('copy'));
});
