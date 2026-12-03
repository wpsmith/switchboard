// What each notification type is called (notification rules spec 1): the panels, menus and Settings use the same words.
import type { NotifyEvent } from './types';

export const NOTIFY_LABEL: Record<NotifyEvent, string> = {
  blocked: 'Needs you',
  'went-ahead': 'Asked, carrying on',
  'turn-finished': 'Finished',
  update: 'Update',
  failed: 'Failed',
  info: 'Informational',
  reminder: 'Reminder',
  machine: 'Machine',
  'not-sent': 'Not sent'
};
