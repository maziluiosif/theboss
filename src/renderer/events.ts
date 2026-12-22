import type { Item, SessionDetail, SessionEvent } from '@shared/types';

/** The session after a change that the main process reported. */
export function applyEvent(detail: SessionDetail, event: SessionEvent): SessionDetail {
  switch (event.type) {
    case 'item': {
      const at = detail.items.findLastIndex((item) => item.id === event.item.id);
      return { ...detail, items: at < 0 ? [...detail.items, event.item] : detail.items.with(at, event.item) };
    }
    case 'delta': {
      const at = detail.items.findLastIndex((item) => item.id === event.itemId);
      if (at < 0) return detail;
      const item = detail.items[at] as Item & { text?: string; output?: string };
      return { ...detail, items: detail.items.with(at, { ...item, [event.field]: (item[event.field] ?? '') + event.text } as Item) };
    }
    case 'state':
      return { ...detail, ...event.patch };
    case 'meta':
      return { ...detail, meta: event.meta };
    default:
      return detail;
  }
}
