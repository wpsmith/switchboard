import type { Ask, Settings } from '../../shared/types';

export function dueReminders(
  asks: Ask[],
  sent: Map<string, number[]>,
  now: number,
  s: Settings['notify']
): string[] {
  const due: string[] = [];

  for (const ask of asks) {
    // Answered asks are never due
    if (ask.state !== 'open') {
      continue;
    }

    const waitedMinutes = (now - ask.since) / (60 * 1000);
    if (waitedMinutes < s.reminderEveryMin) {
      continue;
    }

    const sentCount = sent.get(ask.id)?.length ?? 0;
    if (sentCount >= s.reminderMax) {
      continue;
    }

    // Check if enough time has passed since last reminder
    const sentTimes = sent.get(ask.id) ?? [];
    if (sentTimes.length > 0) {
      const lastSent = Math.max(...sentTimes);
      const timeSinceLastMinutes = (now - lastSent) / (60 * 1000);
      if (timeSinceLastMinutes < s.reminderEveryMin) {
        continue;
      }
    }

    due.push(ask.id);
  }

  return due;
}
