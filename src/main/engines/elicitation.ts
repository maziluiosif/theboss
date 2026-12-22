import type { Question } from '@shared/types';

interface Property {
  type?: string;
  title?: string;
  description?: string;
  enum?: string[];
  oneOf?: { const: string; title: string; description?: string }[];
  items?: { enum?: string[]; anyOf?: { const: string; title: string }[] };
}

export interface FormSchema {
  properties?: Record<string, Property>;
}

const YES = 'Yes';

function choices(property: Property): { value: string; label: string; description?: string }[] {
  if (property.type === 'boolean') return [{ value: 'true', label: YES }, { value: 'false', label: 'No' }];
  const titled = property.oneOf ?? property.items?.anyOf;
  if (titled) return titled.map((option) => ({ value: option.const, label: option.title, description: (option as { description?: string }).description }));
  return (property.enum ?? property.items?.enum ?? []).map((value) => ({ value, label: value }));
}

/** Shows a form that an agent or an MCP server asks for as a list of questions. */
export function formQuestions(schema: FormSchema): Question[] {
  return Object.entries(schema.properties ?? {}).map(([id, property]) => {
    const options = choices(property).map(({ label, description }) => ({ label, description }));
    return {
      id, question: property.description ?? property.title ?? id, header: property.title,
      options, multi: property.type === 'array', allowOther: options.length === 0,
    };
  });
}

/** Turns the chosen labels back into the values that the form's schema wants. */
export function formContent(schema: FormSchema, answers: Record<string, string[]>): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const [id, property] of Object.entries(schema.properties ?? {})) {
    const picked = answers[id];
    if (!picked?.length) continue;
    const known = choices(property);
    const values = picked.map((label) => known.find((choice) => choice.label === label)?.value ?? label);
    if (property.type === 'array') content[id] = values;
    else if (property.type === 'boolean') content[id] = picked[0] === YES;
    else if (property.type === 'number' || property.type === 'integer') content[id] = Number(values[0]);
    else content[id] = values[0];
  }
  return content;
}
