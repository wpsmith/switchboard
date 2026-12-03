// Notification settings (spec 6.9, prototype marker 27; notification rules spec 7): the types, schedules, snoozes and
// per-agent rules. Left out: "Follow macOS Focus" (Focus state can't be read dependably, see the spike findings), the
// notify.sh panels switch (the app replaces notify.sh outright, spec 6.9), and "Send a test notification".
import type { DayName, Delivery, DeepPartial, NotifyEvent, Schedule, Settings, Snooze } from '../../shared/types';
import { NOTIFY_LABEL } from '../../shared/notify';
import { esc, hhmm } from '../format';
import { cloudMark } from './sidebar';
import { navigate, registerView, snapshot, type View } from '../router';

const TYPES: { id: NotifyEvent; hint: string }[] = [
  { id: 'blocked', hint: 'It has stopped until you answer: permission prompts, question prompts, reviews it is waiting on. Stays on screen until you act.' },
  { id: 'went-ahead', hint: 'It made a guess and kept working. Your answer confirms or changes it.' },
  { id: 'turn-finished', hint: 'A turn that ended with a result: tests pass, a pull request opened, a plan written.' },
  { id: 'update', hint: 'The reply to a message like "give me an update", if you have moved on to something else.' },
  { id: 'failed', hint: 'An API error, or a turn that says it failed. Stays on screen until you act.' },
  { id: 'info', hint: 'Progress and FYI turns, and Claude Code messages that need nothing from you.' },
  { id: 'reminder', hint: 'Repeats while an ask waits. See Reminders below.' },
  { id: 'machine', hint: 'A machine went offline or needs sign-in.' },
  { id: 'not-sent', hint: "Claude's input box didn't come back in time for its resends (send.autoResend). It waits in the composer with Send again." }
];
// Spec 6.9: "panel and sound, panel, badge only, or off" (the prototype's banners are panels here).
const DELIVERY: [Delivery, string][] = [
  ['panel+sound', 'Panel and sound'],
  ['panel', 'Panel'],
  ['badge', 'Badge only'],
  ['off', 'Off']
];
const DAYS: [DayName, string, string][] = [
  ['mon', 'M', 'Monday'], ['tue', 'T', 'Tuesday'], ['wed', 'W', 'Wednesday'], ['thu', 'T', 'Thursday'], ['fri', 'F', 'Friday'], ['sat', 'S', 'Saturday'], ['sun', 'S', 'Sunday']
];

const opt = (value: string | number, label: string, cur: string | number | undefined) =>
  `<option value="${value}" ${String(value) === String(cur) ? 'selected' : ''}>${esc(label)}</option>`;
const label = (e: NotifyEvent) => NOTIFY_LABEL[e];

let drawn = ''; // what the pane was last drawn from: a redraw would close an open dropdown
/** Agents added with Add an agent that have no rule yet: shown until the pane closes. */
const added = new Set<string>();

/** When it ends, as the rows say it. */
function until(iso: string): string {
  const t = Date.parse(iso), d = new Date(t);
  if (d.getFullYear() >= 9999) return 'until you resume';
  return new Date().toDateString() === d.toDateString() ? `until ${hhmm(t)}` : `until ${d.toLocaleDateString([], { weekday: 'short' })} ${hhmm(t)}`;
}

/** What a snooze covers, in words. */
function covers(s: Snooze, names: Map<string, string>): [string, string] {
  const types = s.types?.length ? s.types.map(label).join(', ') : 'all types';
  if (s.session) return [names.get(s.session) ?? 'A session', `this session · ${types}`];
  if (s.agent) return [s.agent, `agent · ${types}`];
  return [s.types?.length ? types : 'All notifications', 'all agents'];
}

function scheduleRow(s: Schedule, key: string): string {
  const days = Array.isArray(s.days) && s.days.length ? s.days : DAYS.map(([d]) => d);
  const name = key === 'quiet'
    ? '<b class="snm">Quiet hours</b>'
    : `<input type="text" class="snm" data-sname value="${esc(s.name ?? '')}" aria-label="Schedule name" placeholder="Name">`;
  return `<div class="rule" data-sched="${key}">
    <input type="checkbox" data-son ${s.on ? 'checked' : ''} aria-label="${esc(s.name ?? 'Quiet hours')} on">
    <div class="line">${name}<span class="days">${DAYS.map(([d, l, full]) => `<label class="day"><input type="checkbox" data-day="${d}" ${days.includes(d) ? 'checked' : ''} aria-label="${full}"><b>${l}</b></label>`).join('')}</span>
      <input type="time" data-sfrom value="${esc(s.from)}" aria-label="From"> to <input type="time" data-sto value="${esc(s.to)}" aria-label="Until"></div>
    ${key === 'quiet' ? '<span></span>' : '<button class="icon-x" data-sdel aria-label="Delete this schedule">×</button>'}
    <span></span><label class="line sub"><input type="checkbox" data-sallow ${s.allow?.includes('blocked') ? 'checked' : ''}> Let <b>Needs you</b> through
      <span class="hint">(otherwise its panel waits until ${esc(s.to)})</span></label><span></span></div>`;
}

registerView('notif', (root, v: View) => {
  const snap = snapshot(), n = snap.settings.notify;
  const focus = v.kind === 'notif' ? v.agent : undefined;
  if (focus && !n.agents?.[focus]) added.add(focus);
  const muted = snap.sessions.filter((s) => s.muted);
  const hosts = snap.machines.filter((m) => m.id !== 'local');
  const now = Date.now();
  const snoozes = (n.snoozes ?? []).map((s, i) => ({ s, i })).filter(({ s }) => Date.parse(s.until) > now);
  const agents = [...new Set([...Object.entries(n.agents ?? {}).filter(([, x]) => x).map(([a]) => a), ...added])]; // null: removed
  const names = new Map(snap.sessions.map((s) => [s.id, s.name]));
  const key = JSON.stringify([n, focus, agents, muted.map((s) => [s.id, s.name]), hosts.map((m) => [m.id, m.enabled]), snoozes.length]);
  if (key === drawn && root.querySelector('.nset')) return;
  drawn = key;

  const typeSnooze = (t: NotifyEvent) => snoozes.find(({ s }) => !s.agent && !s.session && s.types?.length === 1 && s.types[0] === t);
  const rows = TYPES.map((t) => {
    const z = typeSnooze(t.id);
    const snz = z
      ? `<span class="why">Snoozed ${esc(until(z.s.until))}</span><button class="chip sm ghost" data-resume="${z.i}">Resume</button>`
      : `<select class="snzsel" data-snooze-type="${t.id}" aria-label="Snooze ${label(t.id)}"><option value="">Snooze…</option><option value="1h">For 1 hour</option><option value="tomorrow">Until tomorrow</option><option value="off">Until I turn it back on</option></select>`;
    return `<tr><td><span class="tdot t-${t.id}"></span> <b>${label(t.id)}</b><span class="hint">${esc(t.hint)}</span></td>
      <td>${snz} <select data-event="${t.id}" aria-label="${label(t.id)}">${DELIVERY.map(([d, l]) => opt(d, l, n.delivery[t.id])).join('')}</select></td></tr>`;
  }).join('');

  const scheds = [scheduleRow({ ...n.quiet, name: 'Quiet hours' }, 'quiet'), ...(n.schedules ?? []).map((s, i) => scheduleRow(s, String(i)))].join('');
  const snoozed = snoozes.length
    ? snoozes.map(({ s, i }) => {
        const [what, scope] = covers(s, names);
        return `<div class="snzrow"><span class="what">${esc(what)}</span><span class="until">${esc(scope)} · ${esc(until(s.until))}</span><button class="chip sm ghost" data-resume="${i}">Resume</button></div>`;
      }).join('')
    : '<div class="line" style="color:var(--ink-3)">Nothing is snoozed. Snooze from a notification, the bell in a session\'s header, or its right-click menu.</div>';
  const agentCards = agents.map((a) => {
    const own = n.agents?.[a] ?? {};
    const sels = TYPES.map((t) => {
      const global = DELIVERY.find(([d]) => d === n.delivery[t.id])?.[1] ?? '';
      return `<span><span class="tdot t-${t.id}"></span> ${label(t.id)}${own[t.id] ? ' <span class="chg">changed</span>' : ''}</span>
        <select data-agent="${esc(a)}" data-aevent="${t.id}" aria-label="${esc(a)}: ${label(t.id)}">${opt('', `As global (${global})`, own[t.id] ?? '')}${DELIVERY.map(([d, l]) => opt(d, l, own[t.id])).join('')}</select>`;
    }).join('');
    return `<div class="agent${a === focus ? ' ag-sel' : ''}" data-agent-card="${esc(a)}"><div class="ah">${esc(a)} <span class="hint">every session named ${esc(a)}</span>
      <button class="chip sm ghost" data-agent-remove="${esc(a)}">Remove</button></div><div class="ov">${sels}</div></div>`;
  }).join('');
  const more = [...new Set(snap.sessions.filter((s) => s.trashedAt == null).map((s) => s.name))].filter((x) => !agents.includes(x)).sort();

  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Notification settings</span><span class="path">What reaches you when the app isn't in front. Badge only counts on the Dock icon; the menu bar count always updates.</span></div></div>
    <div class="nset">
      <div><h4>Types</h4><table><tbody>${rows}</tbody></table></div>
      <div><h4>Schedules <button class="chip sm" data-sadd>Add a schedule</button></h4>${scheds}
        <span class="hint">Panels and sounds become badge only. A schedule belongs to the day it starts; the same start and end is all day.</span></div>
      <div><h4>Snoozed now</h4>${snoozed}</div>
      <div><h4>Agents ${more.length ? `<select class="chip sm" data-agent-add aria-label="Add an agent"><option value="">Add an agent…</option>${more.map((x) => `<option>${esc(x)}</option>`).join('')}</select>` : ''}</h4>
        ${agentCards || '<div class="line" style="color:var(--ink-3)">No agent has rules of its own. An agent is a session name, on any machine.</div>'}</div>
      <div><h4>Reminders</h4><div class="line">Remind me every <select data-num="reminderEveryMin" aria-label="Reminder interval">${[15, 30, 60].map((x) => opt(x, `${x} minutes`, n.reminderEveryMin)).join('')}</select>
        while an ask waits, up to <select data-num="reminderMax" aria-label="Most reminders per ask">${[1, 3, 5].map((x) => opt(x, `${x} ${x === 1 ? 'time' : 'times'}`, n.reminderMax)).join('')}</select></div></div>
      <div><h4>Muted sessions</h4>${
        muted.length
          ? muted.map((s) => `<div class="line">${esc(s.name)} <button class="chip ghost" data-unmute="${esc(s.id)}">Unmute</button></div>`).join('')
          : `<div class="line" style="color:var(--ink-3)">None. Use the bell in a session's header to mute it. A muted session's notifications become badge only.</div>`
      }</div>
      <div><h4>Machines</h4>${
        hosts.length
          ? hosts.map((m) => `<label class="line"><input type="checkbox" data-host="${esc(m.id)}" ${m.enabled ? 'checked' : ''}> ${esc(m.label)}${cloudMark(m)}</label>`).join('')
          : `<div class="line" style="color:var(--ink-3)">No hosts in your ~/.ssh/config.</div>`
      }<span class="hint">Hosts from your ~/.ssh/config, leaving out git hosts. The app doesn't connect to one that's off.</span></div>
    </div>`;
  if (focus) root.querySelector(`[data-agent-card="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'center' });
});

const save = (notify: DeepPartial<Settings['notify']>) => void window.inbox.updateSettings({ notify }).catch(console.error);
const notify = () => snapshot().settings.notify;

/** The schedule a row edits, as it is now with `change`. Quiet hours save under notify.quiet, the rest as the whole list. */
function saveSchedule(row: HTMLElement, change: Partial<Schedule>): void {
  const k = row.dataset.sched!;
  if (k === 'quiet') return save({ quiet: change });
  const list = [...(notify().schedules ?? [])];
  list[Number(k)] = { ...list[Number(k)]!, ...change };
  save({ schedules: list });
}

function scheduleChange(el: HTMLInputElement, row: HTMLElement): void {
  if (el.dataset.son !== undefined) return saveSchedule(row, { on: el.checked });
  if (el.dataset.sname !== undefined) return saveSchedule(row, { name: el.value });
  if (el.dataset.sfrom !== undefined && el.value) return saveSchedule(row, { from: el.value });
  if (el.dataset.sto !== undefined && el.value) return saveSchedule(row, { to: el.value });
  if (el.dataset.sallow !== undefined) return saveSchedule(row, { allow: el.checked ? ['blocked'] : [] });
  if (el.dataset.day) {
    const on = [...row.querySelectorAll<HTMLInputElement>('[data-day]')].filter((x) => x.checked).map((x) => x.dataset.day as DayName);
    return saveSchedule(row, { days: on.length === DAYS.length ? [] : on }); // every day is the empty list
  }
}

document.addEventListener('change', (e) => {
  const el = (e.target as Element).closest<HTMLInputElement | HTMLSelectElement>('.nset select, .nset input');
  if (!el) return;
  const row = el.closest<HTMLElement>('[data-sched]');
  if (row) return scheduleChange(el as HTMLInputElement, row);
  const { event, num, host, snoozeType, agent, aevent, agentAdd } = el.dataset;
  if (host) void window.inbox.updateSettings({ hosts: { [host]: (el as HTMLInputElement).checked } }).catch(console.error); // spec 6.8
  else if (event) save({ delivery: { [event]: el.value as Delivery } });
  else if (num) save({ [num]: Number(el.value) });
  else if (snoozeType && el.value) void window.inbox.executeCommand('notify.snooze', { type: snoozeType, for: el.value }).catch(console.error);
  else if (agent && aevent) save({ agents: { [agent]: { [aevent]: el.value || null } } } as never); // null: as global again
  else if (agentAdd !== undefined && el.value) {
    added.add(el.value);
    navigate({ kind: 'notif', agent: el.value }); // redraws, at its card
  }
});

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.nset button');
  if (!b) return;
  const { unmute, resume, agentRemove } = b.dataset;
  if (unmute) void window.inbox.setMuted(unmute, false).catch(console.error);
  else if (resume !== undefined) save({ snoozes: (notify().snoozes ?? []).filter((_, i) => i !== Number(resume)) });
  else if (agentRemove) {
    added.delete(agentRemove);
    drawn = '';
    if (notify().agents?.[agentRemove]) save({ agents: { [agentRemove]: null } } as never);
    navigate({ kind: 'notif' }); // no longer opened at it
  } else if (b.dataset.sadd !== undefined) {
    const list = notify().schedules ?? [];
    save({ schedules: [...list, { name: `Schedule ${list.length + 2}`, on: true, days: [], from: '18:00', to: '08:00', allow: [] }] });
  } else if (b.dataset.sdel !== undefined) {
    const k = Number(b.closest<HTMLElement>('[data-sched]')!.dataset.sched);
    save({ schedules: (notify().schedules ?? []).filter((_, i) => i !== k) });
  }
});
