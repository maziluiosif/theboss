# The Boss

One desktop app for Claude Code, Codex and Antigravity. Pick any model of any of the three for each session, and switch between them in the middle of one: the next tool gets the conversation so far.

![A session with its changes](docs/changes.png)

## Start

Download the app from the latest green run on the [Actions page](https://github.com/maziluiosif/theboss/actions/workflows/build.yml), under Artifacts (you have to be signed in to GitHub).

- **Mac**: `arm64` is for Apple chips, `x64` for Intel. Drag the app to Applications, then run this once, because the app is not signed by an Apple developer account:

  ```sh
  xattr -cr "/Applications/The Boss.app"
  ```

- **Windows**: run the installer. If SmartScreen stops it, choose More info, then Run anyway.

Or run it from the code, with Node 22 or newer:

```sh
git clone -b claude/project-thread-xumv7o https://github.com/maziluiosif/theboss
cd theboss
npm install
npm start
```

The app uses the `claude`, `codex` and `agy` commands on your computer, with the accounts they are signed in to. If one is missing or signed out, Settings has a button that runs its own installer or sign-in in a terminal. You don't need all three.

## What it does

- Sessions in parallel, by project: search, rename, pin, archive, and continue conversations that started in a command-line tool
- Models, effort and permission mode for each session: ask, accept edits, plan, auto, bypass
- Cards for permissions, questions and plans
- Messages wait in a queue while the agent works, or interrupt it
- `@` for files, `/` for commands, images and files by paste or drop
- Changes: diffs, comments on lines that go to the agent, stage, commit, push, pull requests (through `gh`)
- A git worktree for each session if you want one, and restoring the files to how they were before a message
- Side chat, terminal, file editor, browser, to-do list and background tasks
- Context use, plan limits for Claude and Codex, notifications, light and dark themes

![All models in one menu](docs/models.png)

Not included: cloud and SSH sessions, scheduled tasks, voice, a screen for connectors and plugins (what you set up in each command-line tool still works), and several sessions side by side.

## Develop

`npm run dev` starts the app with live reload. `npm run dist` makes the installers in `release/`. See [CLAUDE.md](CLAUDE.md) for how the code is organized and tested.

The Boss is not made or endorsed by Anthropic, OpenAI or Google. It runs their own programs, unmodified, and each one is used under its own terms.
