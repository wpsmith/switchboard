/**
 * Sign-in dialog (spec 6.8, aws spec 5): what Sign in to AWS will do for a signed-out machine (the CLI, the profile,
 * its SSO session and what else it covers), then the sign-in's progress from Snapshot.awsSignIn. Model settings
 * uses the same status lines for Bedrock's profile (awsStatus).
 */
import { navigate, refresh, registerView, snapshot } from '../router';
import { esc } from '../format';
import type { View } from '../router';
import type { AwsPlan, Snapshot } from '../../shared/types';
import { put } from './ask-detection';

/** The command signing in runs for a machine's AWS profile; Focus's sign-in card shows it too. */
export const ssoCommand = (profile: string | undefined): string => (profile ? `aws sso login --profile ${profile}` : 'aws sso login');

/** 'machine:<id>' or 'bedrock': whose sign-in a button is for. */
type Target = string;
const plans = new Map<Target, AwsPlan>();
const notes = new Map<Target, string>(); // what the last click said (Copied, or an error before any sign-in started)
const started = new Set<Target>(); // a sign-in begun from here this visit: its done or failed line shows
let copiedCode: string | null = null;

const strip = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Forgets a target's plan, note and finished sign-in: a fresh visit. */
export function forgetAws(t: Target): void {
  plans.delete(t);
  notes.delete(t);
  started.delete(t);
}

export function loadPlan(t: Target): void {
  const target = t === 'bedrock' ? { bedrock: true as const } : { machine: t.slice('machine:'.length) };
  void window.inbox.awsPlan(target).then(
    (p) => {
      plans.set(t, p);
      refresh();
    },
    (e: unknown) => {
      notes.set(t, strip(e));
      refresh();
    }
  );
}

export const awsPlanFor = (t: Target): AwsPlan | undefined => plans.get(t);

/** "Profile X, SSO session S. This sign-in also covers A and ask detection." */
export function coversLine(p: AwsPlan): string {
  const head = `Profile <b>${esc(p.profile ?? '')}</b>${p.session ? `, SSO session <b>${esc(p.session)}</b>` : ''}.`;
  return `<p class="covers">${head}${p.covers.length ? ` This sign-in also covers ${esc(list(p.covers))}.` : ''}</p>`;
}

/** The running, done or failed lines for `profile`'s sign-in; the buttons carry `t`. */
export function awsStatus(s: Snapshot, t: Target, profile: string | null): string {
  const a = s.awsSignIn, note = notes.get(t);
  let h = note ? `<div class="aws-note" role="status">${esc(note)}</div>` : '';
  if (!a || a.profile !== profile || (a.state !== 'running' && !started.has(t))) return h;
  if (a.state === 'running') {
    h += `<div class="you-box" role="status">Finish signing in in your browser.${
      a.code ? ` Enter the code <span class="code">${esc(a.code)}</span><button class="chip" name="aws-code" data-aws="code" data-code="${esc(a.code)}">${copiedCode === a.code ? 'Copied' : 'Copy code'}</button>` : ''
    }${a.page ? '<button class="chip" name="aws-page" data-aws="page">Open the page again</button>' : ''}<button class="chip ghost" name="aws-cancel" data-aws="cancel">Cancel</button></div>`;
  } else if (a.state === 'done') {
    const back = a.reconnected?.length ? ` ${esc(list(a.reconnected))} reconnected.` : '';
    h += `<div class="ok-box" role="status">Signed in to AWS as profile ${esc(a.profile)}.${back}${a.classifier ? ' Ask detection is using the model again.' : ''}</div>`;
  } else h += `<div class="err" role="alert">${esc(a.error ?? 'The sign-in failed.')}</div><button class="chip" name="aws-again" data-aws="run">Try again</button>`;
  return h;
}

function draw(s: Snapshot, machine: string): string {
  const t = `machine:${machine}`, p = plans.get(t), m = s.machines.find((x) => x.id === machine);
  const profile = p?.profile ?? m?.awsProfile ?? 'default';
  if (!p) return notes.has(t) ? awsStatus(s, t, profile) : '<p role="status">Checking the AWS CLI…</p>';
  if (!p.cli)
    return `<p>The AWS CLI isn't installed.</p><div class="acts"><button class="send" name="aws-install" data-aws="install">Install the AWS CLI</button></div>${awsStatus(s, t, profile)}`;
  if (!p.exists)
    return `<p>Profile <b>${esc(profile)}</b> doesn't exist on this Mac yet.</p><div class="acts"><button class="send" name="aws-setup" data-aws="setup">Set up AWS sign-in</button><button class="btn" name="aws-recheck" data-aws="recheck">Check again</button></div>${awsStatus(s, t, profile)}`;
  const running = s.awsSignIn?.state === 'running' && s.awsSignIn.profile === profile;
  return `<p>Switchboard runs this on this Mac. Your browser opens to sign in.</p><pre class="cmd mono">${esc(ssoCommand(m?.awsProfile))}</pre>${coversLine(p)}${
    running ? '' : `<div class="acts"><button class="send" name="aws-run" data-aws="run">Sign in to AWS</button><button class="btn" name="aws-copy" data-aws="copy">Copy the command</button></div>`
  }${awsStatus(s, t, profile)}`;
}

registerView('signin', (root, v: View) => {
  if (v.kind !== 'signin') return;
  const machine = v.machine, t = `machine:${machine}`;
  let body = root.querySelector<HTMLElement>('.signin-ui');
  if (body?.dataset.awsTarget !== t) {
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Sign in to AWS</span><span class="path">AWS sign-in for ${esc(machine)} has expired</span></div></div>
      <div class="signin-ui" data-aws-target="${esc(t)}"></div>`;
    body = root.querySelector<HTMLElement>('.signin-ui')!;
    forgetAws(t);
    loadPlan(t);
  }
  put(body, draw(snapshot(), machine));
});

/** The click's sign-in call, for a machine or for Bedrock. */
async function act(t: Target, what: string, el: HTMLElement): Promise<void> {
  const machine = t.startsWith('machine:') ? t.slice('machine:'.length) : null;
  const inbox = window.inbox;
  switch (what) {
    case 'install':
      return navigate({ kind: 'setup' });
    case 'recheck':
      return loadPlan(t);
    case 'code': {
      const code = el.dataset.code ?? '';
      await navigator.clipboard.writeText(code);
      copiedCode = code;
      return refresh();
    }
    case 'page':
    case 'cancel':
      return inbox.signInPage(what === 'page' ? 'open' : 'cancel');
    case 'setup':
      await (machine ? inbox.signIn(machine, 'setup') : inbox.bedrockSignIn('setup'));
      notes.set(t, 'Answer its questions in Terminal, then click Check again.');
      return refresh();
    case 'copy':
      if (!machine) return;
      await inbox.signIn(machine, 'copy');
      notes.set(t, "Copied. Run it in Terminal, then click I've signed in.");
      return refresh();
    case 'run':
      started.add(t);
      notes.delete(t);
      refresh();
      try {
        await (machine ? inbox.signIn(machine, 'run') : inbox.bedrockSignIn('run'));
      } catch (e) {
        // The failed line says why once a sign-in ran; this covers one that never started ("Another AWS sign-in is running.").
        if (snapshot().awsSignIn?.state !== 'failed') notes.set(t, strip(e));
      }
      return refresh();
  }
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('[data-aws]');
  const t = b?.closest<HTMLElement>('[data-aws-target]')?.dataset.awsTarget;
  if (!b || !t) return;
  void act(t, b.dataset.aws ?? '', b).catch((err: unknown) => {
    notes.set(t, strip(err));
    refresh();
  });
});
