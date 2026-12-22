import type { SessionDetail, SessionEvent } from '../../src/shared/types';
import { applyEvent } from '../../src/renderer/events';

/** Keeps a copy of the sessions from events alone, as the window does. */
export function applyEvents(details: Map<string, SessionDetail>, event: SessionEvent): void {
  if (event.type === 'removed') {
    details.delete(event.id);
    return;
  }
  const id = event.type === 'meta' ? event.meta.id : event.id;
  if (event.type === 'meta' && !details.has(id)) {
    details.set(id, { meta: event.meta, items: [], prompts: [], todos: [], tasks: [], queue: [], commands: [] });
    return;
  }
  details.set(id, applyEvent(details.get(id)!, event));
}

export async function waitUntil(check: () => boolean, timeout: number, explain?: () => string): Promise<void> {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out. ${explain?.() ?? ''}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
