import { ENGINE_NAMES, type Item } from '@shared/types';

const LIMIT = 40_000;

function line(item: Item): string {
  switch (item.type) {
    case 'user':
      return `User: ${item.text}`;
    case 'assistant':
      return `${ENGINE_NAMES[item.engine]}: ${item.text}`;
    case 'plan':
      return `Proposed plan:\n${item.text}`;
    case 'tool':
      return item.parent ? '' : `[${item.name}${item.title ? ` ${item.title}` : ''}${item.status === 'done' ? '' : `, ${item.status}`}]`;
    default:
      return '';
  }
}

/** The conversation as text, for an engine that has not seen it. Keeps the end when it is too long. */
export function transcript(items: Item[]): string {
  const text = items.map(line).filter(Boolean).join('\n\n');
  return text.length <= LIMIT ? text : `[Earlier part left out]\n${text.slice(-LIMIT)}`;
}

export function withHandoff(items: Item[], text: string, side: boolean): string {
  const history = transcript(items);
  if (!history) return text;
  const intro = side
    ? 'This is a side question about the conversation below. Answer it briefly and do not change any files.'
    : 'You are taking over the conversation below, which happened in another coding agent in this same folder. ' +
      'The file changes it mentions are already on disk. Continue from there.';
  return `${intro}\n\n<conversation>\n${history}\n</conversation>\n\n${text}`;
}
