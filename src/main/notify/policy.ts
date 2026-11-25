import type { NotifyEvent, Delivery, Settings } from '../../shared/types';

export function decide(
  event: NotifyEvent,
  ctx: { muted: boolean; settings: Settings; now: Date }
): Delivery {
  const configured = ctx.settings.notify.delivery[event];

  // Off stays off
  if (configured === 'off') {
    return 'off';
  }

  // Muted session is badge only
  if (ctx.muted) {
    return 'badge';
  }

  // Quiet hours
  if (ctx.settings.notify.quiet.on) {
    if (isQuietHours(ctx.now, ctx.settings.notify.quiet.from, ctx.settings.notify.quiet.to)) {
      return 'badge';
    }
  }

  return configured;
}

function isQuietHours(now: Date, from: string, to: string): boolean {
  const hour = now.getHours();
  const minute = now.getMinutes();
  const nowMinutes = hour * 60 + minute;

  const [fromHour, fromMin] = from.split(':').map(Number);
  const fromMinutes = fromHour * 60 + fromMin;

  const [toHour, toMin] = to.split(':').map(Number);
  const toMinutes = toHour * 60 + toMin;

  // Handle windows that cross midnight
  if (fromMinutes > toMinutes) {
    // e.g., 19:00 to 08:00
    return nowMinutes >= fromMinutes || nowMinutes < toMinutes;
  } else {
    // e.g., 22:00 to 23:00
    return nowMinutes >= fromMinutes && nowMinutes < toMinutes;
  }
}

export function soundFor(event: NotifyEvent): 'Sosumi' | 'Glass' | null {
  if (event === 'blocked' || event === 'failed' || event === 'not-sent') {
    return 'Sosumi';
  }
  if (event === 'update' || event === 'turn-finished') {
    return 'Glass';
  }
  return null;
}

export function autoCloseMs(event: NotifyEvent): number | null {
  if (event === 'blocked' || event === 'failed' || event === 'not-sent') {
    return null;
  }
  if (event === 'turn-finished') {
    return 15000;
  }
  if (event === 'went-ahead') {
    return 9000;
  }
  // reminder, update, machine default to some reasonable value
  return 9000;
}
