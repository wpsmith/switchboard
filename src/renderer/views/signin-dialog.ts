/**
 * Sign-in dialog (spec 6.8): offers to run 'aws sso login' for a signed-out machine,
 * or copy the command so the user can run it themselves.
 */
import { registerView } from '../router';
import { esc } from '../format';
import type { View } from '../router';

registerView('signin', (root, v: View) => {
  if (v.kind !== 'signin') return;

  const machine = v.machine;
  const command = 'aws sso login --profile qa-dev';

  root.innerHTML = `<div class="head">
      <div class="ttl">
        <span class="name">Sign in to AWS</span>
        <span class="path">AWS sign-in for ${esc(machine)} has expired</span>
      </div>
    </div>
    <div style="padding: 18px">
      <p>Run this command to sign in again:</p>
      <pre class="mono" style="background: rgba(0,0,0,.05); padding: 10px; border-radius: 6px; margin: 12px 0">${esc(command)}</pre>
      <div style="display: flex; gap: 10px; margin-top: 18px">
        <button class="send" id="run-signin">Run it</button>
        <button id="copy-signin">I'll run it myself</button>
      </div>
    </div>`;

  root.querySelector('#run-signin')!.addEventListener('click', () => {
    void window.inbox.signIn(machine, 'run');
  });

  root.querySelector('#copy-signin')!.addEventListener('click', () => {
    void window.inbox.signIn(machine, 'copy');
  });
});
