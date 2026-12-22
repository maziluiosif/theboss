# The Boss

An Electron app that shows Claude Code, Codex and Antigravity in one interface. It starts the tools that the user installed, with their own sign-in. It never reads or stores their credentials: signing in runs the vendor's own command in a terminal. Keep it that way, because the vendors' terms depend on it.

- `src/shared/types.ts`: everything that crosses between the main process and the window. New calls go in `Api` and `API_METHODS`.
- `src/main/engines/`: one file per tool. Each turns its protocol into the shared `Item`, `Prompt` and `SessionEvent` types. `claude.ts` uses the Claude Agent SDK, `codex.ts` talks to `codex app-server`, `antigravity.ts` to `agy acp`.
- `src/main/sessions.ts`: the sessions, their queue, and switching the engine inside a session.
- `src/renderer/`: the React interface.
- `tests/fakes/`: a fake Anthropic and OpenAI API and a fake `agy`. Tests run the real `claude` and `codex` against them, so both must be on the PATH.

Checks: `npm run typecheck`, `npm test`, `npm run test:e2e` (on Linux without a screen: `xvfb-run -a npm run test:e2e`).

`SCREENSHOTS=docs npx playwright test` takes the README pictures again, on a screen of at least 2880 by 1800.
