// Notification settings (spec 6.9, prototype marker 27), ported from the prototype's renderNotif.
// Left out: "Follow macOS Focus" (Focus state can't be read dependably, see the spike findings), the
// notify.sh panels switch (the app replaces notify.sh outright, spec 6.9), and "Send a test notification".
import type { Delivery, DeepPartial, NotifyEvent, Settings } from '../../shared/types';
import { esc } from '../format';
import { navigate, registerView, snapshot } from '../router';

const TYPES: { id: NotifyEvent; label: string; hint: string }[] = [
  { id: 'blocked', label: 'An agent is blocked on you', hint: 'It has stopped until you answer: question prompts, permission prompts, reviews it is waiting on. Stays on screen until you act.' },
  { id: 'went-ahead', label: 'An agent asked and went ahead', hint: 'It picked a default and kept working. Your answer confirms or changes it.' },
  { id: 'update', label: 'An update you asked for arrived', hint: 'The reply to a message like "give me an update", if you have moved on to something else.' },
  { id: 'reminder', label: 'Reminders for unanswered asks', hint: 'Repeats while an ask waits. See Reminders below.' },
  { id: 'failed', label: 'A workflow or agent failed', hint: 'Including an agent that ran out of retries. Stays on screen until you act.' },
  { id: 'machine', label: 'A machine went offline or needs sign-in', hint: '' },
  { id: 'turn-finished', label: 'A session finished its turn', hint: 'What your notify.sh pop-up panels showed. Noisy, so badge only by default.' }
];
// Spec 6.9: "panel and sound, panel, badge only, or off" (the prototype's banners are panels here).
const DELIVERY: [Delivery, string][] = [
  ['panel+sound', 'Panel and sound'],
  ['panel', 'Panel'],
  ['badge', 'Badge only'],
  ['off', 'Off']
];

const opt = (value: string | number, label: string, cur: string | number) =>
  `<option value="${value}" ${String(value) === String(cur) ? 'selected' : ''}>${esc(label)}</option>`;

let drawn = ''; // what the pane was last drawn from: a redraw would close an open dropdown

registerView('notif', (root) => {
  const snap = snapshot(), n = snap.settings.notify;
  const muted = snap.sessions.filter((s) => s.muted);
  const hosts = snap.machines.filter((m) => m.id !== 'local');
  const key = JSON.stringify([n, muted.map((s) => [s.id, s.name]), hosts.map((m) => [m.id, m.enabled])]);
  if (key === drawn && root.querySelector('.nset')) return;
  drawn = key;
  const rows = TYPES.map(
    (t) => `<tr><td><b>${t.label}</b>${t.hint ? `<span class="hint">${esc(t.hint)}</span>` : ''}</td>
    <td><select data-event="${t.id}" aria-label="${t.label}">${DELIVERY.map(([v, l]) => opt(v, l, n.delivery[t.id])).join('')}</select></td></tr>`
  ).join('');
  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Notification settings</span><span class="path">What reaches you when the app isn't in front. The menu bar count always updates.</span></div></div>
    <div class="nset">
      <table><tbody>${rows}</tbody></table>
      <div><h4>Reminders</h4><div class="line">Remind me every <select data-num="reminderEveryMin" aria-label="Reminder interval">${[15, 30, 60].map((v) => opt(v, `${v} minutes`, n.reminderEveryMin)).join('')}</select>
        while an ask waits, up to <select data-num="reminderMax" aria-label="Most reminders per ask">${[1, 3, 5].map((v) => opt(v, `${v} ${v === 1 ? 'time' : 'times'}`, n.reminderMax)).join('')}</select></div></div>
      <div><h4>Quiet hours</h4>
        <label class="line"><input type="checkbox" data-quiet="on" ${n.quiet.on ? 'checked' : ''}> Badge only between <input type="time" data-quiet="from" value="${esc(n.quiet.from)}" aria-label="Quiet from"> and <input type="time" data-quiet="to" value="${esc(n.quiet.to)}" aria-label="Quiet until"></label></div>
      <div><h4>Muted sessions</h4>${
        muted.length
          ? muted.map((s) => `<div class="line">${esc(s.name)} <button class="chip ghost" data-unmute="${esc(s.id)}">Unmute</button></div>`).join('')
          : `<div class="line" style="color:var(--ink-3)">None. Use the bell in a session's header to mute it. A muted session's notifications become badge only.</div>`
      }</div>
      <div><h4>Machines</h4>${
        hosts.length
          ? hosts.map((m) => `<label class="line"><input type="checkbox" data-host="${esc(m.id)}" ${m.enabled ? 'checked' : ''}> ${esc(m.label)}</label>`).join('')
          : `<div class="line" style="color:var(--ink-3)">No hosts in your ~/.ssh/config.</div>`
      }<span class="hint">Hosts from your ~/.ssh/config, leaving out git hosts. The app doesn't connect to one that's off.</span></div>
      <div><h4>Claude Code hook</h4><div class="line">Switchboard's hook replaces notify.sh in Claude's settings.json. <button class="chip" data-hooksetup="1">Replace notify.sh…</button></div></div>
    </div>`;
});

const save = (notify: DeepPartial<Settings['notify']>) => void window.inbox.updateSettings({ notify }).catch(console.error);

document.addEventListener('change', (e) => {
  const el = (e.target as Element).closest<HTMLInputElement | HTMLSelectElement>('.nset select, .nset input');
  if (!el) return;
  const { event, num, quiet, host } = el.dataset;
  if (host) void window.inbox.updateSettings({ hosts: { [host]: (el as HTMLInputElement).checked } }).catch(console.error); // spec 6.8
  else if (event) save({ delivery: { [event]: el.value as Delivery } });
  else if (num) save({ [num]: Number(el.value) });
  else if (quiet === 'on') save({ quiet: { on: (el as HTMLInputElement).checked } });
  else if ((quiet === 'from' || quiet === 'to') && el.value) save({ quiet: { [quiet]: el.value } });
});

document.addEventListener('click', (e) => {
  if ((e.target as Element).closest('.nset [data-hooksetup]')) return navigate({ kind: 'hook' });
  const b = (e.target as Element).closest<HTMLButtonElement>('.nset [data-unmute]');
  if (b?.dataset.unmute) void window.inbox.setMuted(b.dataset.unmute, false).catch(console.error);
});
