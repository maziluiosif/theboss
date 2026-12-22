#!/usr/bin/env node
// Stands in for `agy acp`. Built on the official ACP library, which checks every message of the client against the schema.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk';

if (process.argv[2] === '--version') {
  console.log('1.5.27');
  process.exit(0);
}
if (process.argv[2] !== 'acp') process.exit(2);

const sessions = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const select = (id, category, currentValue, values) => ({
  id, name: id, category, type: 'select', currentValue, options: values.map(([value, name]) => ({ value, name })),
});
const options = (session) => [
  select('model', 'model', session.model, [['gemini-pro', 'Gemini Pro'], ['gemini-flash', 'Gemini Flash']]),
  select('thought_level', 'thought_level', session.effort, [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]),
  select('mode', 'mode', session.mode, [['default', 'Default'], ['accept-edits', 'Accept edits'], ['plan', 'Plan']]),
];
const create = (cwd) => ({ cwd, model: 'gemini-pro', effort: 'medium', mode: 'default', history: [] });
const find = (id) => {
  const session = sessions.get(id);
  if (!session) throw new RequestError(-32002, `Session not found: ${id}`);
  return session;
};
const signedIn = () => {
  if (process.env.FAKE_AGY_SIGNED_OUT) throw new RequestError(-32000, 'Authentication required');
};

agent({ name: 'Fake Antigravity' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentInfo: { name: 'Antigravity ACP Server', version: '1.5.27' },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, close: {}, resume: {} }, promptCapabilities: { image: true } },
  }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    signedIn();
    const sessionId = `agy-${sessions.size + 1}`;
    sessions.set(sessionId, create(params.cwd));
    return { sessionId, configOptions: options(sessions.get(sessionId)) };
  })
  .onRequest(methods.agent.session.resume, ({ params }) => {
    if (!sessions.has(params.sessionId)) sessions.set(params.sessionId, create(params.cwd));
    return { configOptions: options(sessions.get(params.sessionId)) };
  })
  .onRequest(methods.agent.session.load, async ({ params, client }) => {
    const update = (value) => client.notify(methods.client.session.update, { sessionId: params.sessionId, update: value });
    await update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'An old question' } });
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'An old answer' } });
    sessions.set(params.sessionId, create(params.cwd));
    return { configOptions: options(sessions.get(params.sessionId)) };
  })
  .onRequest(methods.agent.session.list, ({ params }) => ({
    sessions: [{ sessionId: 'agy-old', cwd: params.cwd ?? '/', title: 'An old session', updatedAt: '2026-12-01T10:00:00Z' }],
  }))
  .onRequest(methods.agent.session.close, () => ({}))
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    find(params.sessionId).mode = params.modeId;
    return {};
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    const session = find(params.sessionId);
    if (params.configId === 'model') session.model = params.value;
    if (params.configId === 'thought_level') session.effort = params.value;
    return { configOptions: options(session) };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    find(params.sessionId).cancelled = true;
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const { sessionId } = params;
    const session = find(sessionId);
    session.cancelled = false;
    const text = params.prompt.map((part) => part.text ?? '').join('\n');
    const update = (value) => client.notify(methods.client.session.update, { sessionId, update: value });
    const say = async (words, delay = 0) => {
      for (const part of words.match(/[\s\S]{1,8}/g)) {
        if (session.cancelled) return;
        await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } });
        if (delay) await sleep(delay);
      }
    };
    await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me think.' } });
    if (text.includes('[write]')) {
      const path = join(session.cwd, 'hello.txt');
      const toolCallId = 'call-1';
      await update({
        sessionUpdate: 'tool_call', toolCallId, title: 'Write hello.txt', kind: 'edit', status: 'pending', locations: [{ path }],
        content: [{ type: 'diff', path, oldText: null, newText: 'hello\nworld\n' }],
      });
      let allowed = session.mode === 'accept-edits';
      if (!allowed) {
        const { outcome } = await client.request(methods.client.session.requestPermission, {
          sessionId, toolCall: { toolCallId },
          options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
        });
        allowed = outcome.outcome === 'selected' && outcome.optionId === 'yes';
      }
      if (allowed) writeFileSync(path, 'hello\nworld\n');
      await update({ sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' });
      await say(allowed ? 'Wrote the file.' : 'I did not write the file.');
    } else if (text.includes('[ask]')) {
      const answer = await client.request(methods.client.elicitation.create, {
        sessionId, mode: 'form', message: 'Pick one',
        requestedSchema: { type: 'object', properties: { color: { type: 'string', description: 'Which color?', oneOf: [{ const: 'r', title: 'Red' }, { const: 'b', title: 'Blue' }] } } },
      });
      await say(`You picked ${JSON.stringify(answer.content)}`);
    } else if (text.includes('[slow]')) await say('word '.repeat(600), 40);
    else await say(`${session.model}/${session.effort}/${session.mode}${text.includes('<conversation>') ? ' with the earlier conversation' : ''}`);
    await update({ sessionUpdate: 'plan', entries: [{ content: 'First step', priority: 'high', status: 'completed' }] });
    await update({ sessionUpdate: 'usage_update', used: 5000, size: 100000 });
    return { stopReason: session.cancelled ? 'cancelled' : 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
