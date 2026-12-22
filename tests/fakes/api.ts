import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for the Anthropic and OpenAI APIs, so the real command-line tools can run in tests without an account.
 * What it does depends on a word in the last message:
 *   [write]  writes hello.txt        [run]  runs a command       [ask]  asks a question
 *   [plan]   proposes a plan         [slow] streams slowly       anything else gets a short answer
 */
type Json = Record<string, unknown>;

export interface FakeApi {
  url: string;
  requests: { path: string; body: Json }[];
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let count = 0;
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}${count++}`;

function sse(response: ServerResponse, type: string, data: Json): void {
  response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

/** All text in a request, without the escapes of JSON, which double every backslash of a Windows path. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

function wordIn(text: string): string | undefined {
  return [...text.matchAll(/\[(write|run|ask|plan|slow)\]/g)].at(-1)?.[1];
}

function answerTo(text: string): string {
  return text.includes('<conversation>')
    ? 'I have read the earlier conversation and can go on from there.'
    : 'Hello from the **fake model**.\n\n```ts\nconst answer = 42;\n```';
}

/* Anthropic Messages API */

interface Message { role: string; content: string | ({ type: string; text?: string } & Json)[] }

async function anthropic(body: Json, response: ServerResponse): Promise<void> {
  const messages = body.messages as Message[];
  const users = messages.filter((message) => message.role === 'user');
  const last = users.at(-1)!;
  const done = typeof last.content !== 'string' && last.content.some((block) => block.type === 'tool_result');
  const texts = users.map((message) => (typeof message.content === 'string' ? message.content
    : message.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')));
  const text = texts.at(-1) ?? '';
  const tools = ((body.tools as { name: string }[]) ?? []).map((tool) => tool.name);
  // Claude Code wants the plan in a file of its choice before it shows it.
  const everything = JSON.stringify(messages);
  const readable = strings([body.system, messages]).join('\n');
  const planFile = /[^"'`\s]+[\\/]plans[\\/][\w-]+\.md/.exec(readable)?.[0];
  const planning = texts.some((entry) => wordIn(entry) === 'plan') && !everything.includes('"ExitPlanMode"');
  const planned = planning && everything.includes('"name":"Write"');
  const word = !tools.length ? undefined : planning ? 'plan' : done ? undefined : wordIn(text);

  response.writeHead(200, { 'content-type': 'text/event-stream' });
  sse(response, 'message_start', {
    message: {
      id: id('msg'), type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 1200, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  });
  let index = 0;
  const say = async (words: string, delay: number) => {
    sse(response, 'content_block_start', { index, content_block: { type: 'text', text: '' } });
    for (const part of words.match(/[\s\S]{1,8}/g) ?? []) {
      if (response.destroyed) return;
      sse(response, 'content_block_delta', { index, delta: { type: 'text_delta', text: part } });
      if (delay) await sleep(delay);
    }
    sse(response, 'content_block_stop', { index: index++ });
  };
  const use = (name: string, input: Json) => {
    sse(response, 'content_block_start', { index, content_block: { type: 'tool_use', id: id('toolu'), name, input: {} } });
    sse(response, 'content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    sse(response, 'content_block_stop', { index: index++ });
  };
  const cwd = /working directory: ([^\n]+)/i.exec(readable)?.[1]?.trim() ?? '.';
  if (word === 'write') use('Write', { file_path: `${cwd}/hello.txt`, content: 'hello\nworld\n' });
  else if (word === 'run') use('Bash', { command: 'touch ran.txt && echo it-ran', description: 'Create a file' });
  else if (word === 'ask') {
    use('AskUserQuestion', {
      questions: [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cold' }] }],
    });
  } else if (word === 'plan' && !planned) use('Write', { file_path: planFile!, content: '# The plan\n\n1. Do it\n2. Check it' });
  else if (word === 'plan') use('ExitPlanMode', {});
  else await say(done ? `Done. The tool said: ${JSON.stringify(last.content).slice(0, 300)}` : wordIn(text) === 'slow' ? 'word '.repeat(600) : answerTo(text), wordIn(text) === 'slow' ? 40 : 0);
  sse(response, 'message_delta', { delta: { stop_reason: word && word !== 'slow' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 40 } });
  sse(response, 'message_stop', {});
  response.end();
}

/* OpenAI Responses API */

async function openai(body: Json, response: ServerResponse): Promise<void> {
  const input = body.input as ({ type?: string; role?: string; content?: { text?: string }[]; output?: unknown } & Json)[];
  const lastUser = input.findLastIndex((entry) => entry.role === 'user');
  const text = input[lastUser]?.content?.map((part) => part.text ?? '').join('\n') ?? '';
  const outputs = input.slice(lastUser + 1).filter((entry) => String(entry.type).endsWith('_output'));
  const tools = JSON.stringify(body.tools ?? []);
  const word = outputs.length ? undefined : wordIn(text);
  const responseId = id('resp');
  let sequence = 0;
  const send = (type: string, data: Json) => sse(response, type, { sequence_number: sequence++, ...data });

  response.writeHead(200, { 'content-type': 'text/event-stream' });
  send('response.created', { response: { id: responseId, object: 'response', status: 'in_progress', model: body.model, output: [] } });
  const finish = (item: Json) => {
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', {
      response: {
        id: responseId, object: 'response', status: 'completed', model: body.model, output: [item],
        usage: { input_tokens: 1500, input_tokens_details: { cached_tokens: 0 }, output_tokens: 30, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1530 },
      },
    });
    response.end();
  };
  const shell = (command: string) => {
    const name = tools.includes('"exec_command"') ? 'exec_command' : 'shell_command';
    const args = name === 'exec_command' ? { cmd: command } : { command };
    finish({
      type: 'function_call', id: id('fc'), call_id: id('call'), name, status: 'completed',
      arguments: JSON.stringify({ ...args, sandbox_permissions: 'require_escalated', justification: 'Needed for the test' }),
    });
  };
  // Newer models call every tool through a script.
  const scripted = !body.tools && JSON.stringify(input).includes('"name":"exec"');
  if (scripted && (word === 'write' || word === 'run')) {
    const script = word === 'write'
      ? 'text(await tools.apply_patch("*** Begin Patch\\n*** Add File: hello.txt\\n+hello\\n+world\\n*** End Patch\\n"));'
      : 'text(await tools.exec_command({ cmd: "touch ran.txt && echo it-ran", sandbox_permissions: "require_escalated", justification: "Needed for the test" }));';
    finish({ type: 'custom_tool_call', id: id('ctc'), call_id: id('call'), name: 'exec', status: 'completed', input: script });
    return;
  }
  if (word === 'write' && tools.includes('"apply_patch"')) {
    const patch = '*** Begin Patch\n*** Add File: hello.txt\n+hello\n+world\n*** End Patch\n';
    finish({ type: 'custom_tool_call', id: id('ctc'), call_id: id('call'), name: 'apply_patch', status: 'completed', input: patch });
    return;
  }
  if (word === 'run' || word === 'write') {
    shell('touch ran.txt && echo it-ran');
    return;
  }
  const words = outputs.length ? `Done. The tool said: ${JSON.stringify(outputs[0].output).slice(0, 300)}`
    : word === 'plan' ? '<proposed_plan>\n# The plan\n\n1. Do it\n2. Check it\n</proposed_plan>' : word === 'slow' ? 'word '.repeat(600) : answerTo(text);
  const item = { type: 'message', id: id('msg'), role: 'assistant', status: 'in_progress', content: [] as Json[] };
  send('response.output_item.added', { output_index: 0, item });
  send('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
  for (const part of words.match(/[\s\S]{1,8}/g) ?? []) {
    if (response.destroyed) return;
    send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: part });
    if (word === 'slow') await sleep(40);
  }
  finish({ ...item, status: 'completed', content: [{ type: 'output_text', text: words, annotations: [] }] });
}

export async function fakeApi(): Promise<FakeApi> {
  const requests: FakeApi['requests'] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const path = request.url!.split('?')[0];
    let body: Json = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as Json;
    } catch {
      // Compressed telemetry. Not needed.
    }
    requests.push({ path, body });
    if (path.endsWith('/messages')) await anthropic(body, response);
    else if (path.endsWith('/responses')) await openai(body, response);
    else if (path.endsWith('/count_tokens')) response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1200}');
    else response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"type":"not_found_error","message":"not found"}}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
