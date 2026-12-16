# Second Brain

**A galaxy of everything you've written and talked through, with a desktop companion that remembers it all.**

Second Brain turns your notes, your Claude Code and Codex sessions, your Claude chats and an imported chat history into a 3D galaxy you can fly through, search and read. Beside it lives a small companion that sits on your desktop, texts you in a voice you give it, remembers what you tell it, and can do things on your computer when you ask.

It comes in two parts that work together:

- **The hub**: the galaxy, your notes, the companion, and a quick chat with Claude, Codex or a council of both. One Node file and a few HTML pages, no build step.
- **The Second Brain app**: a Windows desktop app for coding agents (Claude Code, Codex, local models and more) with your vault built in. Ask a council of AIs at once, and let any agent search and save your notes.

Everything runs locally. There's no account and no cloud service of its own.

![The galaxy: notes, sessions and a companion's chat history as stars around a black hole](docs/galaxy.png)

## Why

Most of what I know now lives in conversations: with friends, with Claude, with Codex, in notes I wrote once and never opened again. I wanted one place where all of it is visible at once, where related things are physically near each other, and where I can just ask something that knows all of it.

The galaxy is for looking. The companion is for asking.

## What it does

### The galaxy

- **Every note, session and conversation is a star.** Groups become constellations: each folder in `notes/`, your Claude Code sessions, your Codex sessions, your Claude chats.
- **Links are drawn between related stars.** `[[Wiki links]]` you write, sessions from the same project chained in time order, and items that share distinctive words.
- **A real chat history becomes fireflies.** Each day of messages is a light drifting around the center, brighter on the days you talked more.
- **Click a star to read it.** Notes render with their links, and conversations show turn by turn.
- **Search everything**, including the full text of notes and every imported message.
- **The hub** sends a message to Claude or Codex through their CLIs, with the selected star attached as context, and saves any reply as a note.
- **Sync Claude chats** opens the Claude app with a request to summarize your recent chats into notes, since those live on Anthropic's servers rather than on your disk.

- **A Home panel** with what changed, recently updated pages, where everything comes from, and small charts of your activity. Note headings (`##`) show as small "idea" lights around their star.

The galaxy view is adapted from [second-brain-black-hole](https://github.com/williamwasen/second-brain-black-hole) by William Wasen (MIT).

### Notes

- **Write notes in the galaxy** with **New note**, or edit any note in place: open its star and press **Edit note**. Saving keeps the previous version in `backups/notes`.
- **Link notes** with `[[Their title]]`. Links become lines between stars.
- **Notes are plain markdown files** in `notes/`, one folder per group, so any editor (or Obsidian) can open them too. Press **Sync** after editing outside the app.

### The council

Ask several AIs the same question at once and get one answer back.

- **In the hub**, pick the **Council** tab. Claude and Codex answer in parallel, then Claude reads both and replies with a **Verdict**, **Where they agreed** and **Where they split**. Change the members in `config.json` (see [Settings](#settings)).
- **In the app**, type `/council` and a question in any thread. Your current agent chairs: it sends the question to the other agents at the same time as separate threads you can watch, then gives the verdict. Pick members with `@`, for example `/council @opus @gpt-5 review the auth code`.

### The companion

<img src="docs/companion.png" alt="The companion's chat window above a small bunny on the desktop" width="300" align="right">

- **A small always-on-top window** that strolls along the bottom of your screen, pops up with a line now and then, and notices when you've been away.
- **Drag it anywhere** on your desktop; it remembers the spot. **Right-click** it for its options: text, setup, voice, permissions, the galaxy, quiet, stay and close.
- **Text it** like you'd text a person. It answers in short messages in the voice you set up.
- **It remembers.** It saves facts you tell it, keeps a running summary of your conversations, and searches your whole Second Brain before answering, so it can bring up things from weeks ago.
- **Voice wake phrases.** "Hey Sam" or "rise and shine Sam, how's it going" opens the chat with what you said. This uses the speech recognizer built into Windows, and nothing is recorded.
- **It does things for you**, each behind a permission you control:
  - texts a Discord channel as you ("tell the group I'll be on in 10")
  - sets reminders
  - opens apps, files and links
  - runs PowerShell commands and reads you the result
  - hands bigger jobs to the Claude desktop app with the task written out

<br clear="right">

### Your companion's personality

![The setup page: names, a description, chat history import](docs/setup.png)

The setup page asks who your companion is. You can:

- **describe them in your own words**: who they are to you, how they text, their personality, things they've said;
- **import a real chat history** so they text the way that person did: a [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) export (HTML or JSON) or a WhatsApp "Export chat" file. Pick which speaker is your companion and it learns their voice, shares their real messages, and can search every one of them;
- **or both.** A few sentences of description plus a chat history works best.

## The Second Brain app

![The Second Brain app with the vault open](docs/app-vault.png)

A desktop app for running coding agents on your projects, with your Second Brain built in.

- **All your agents in one window**: Claude Code, Codex, OpenCode, Qwen Code and other agents you have installed, each signed in with your own account. Agents edit files in your projects, run commands, and show every change as a diff you can review before you commit.
- **Built-in git**: branches, worktrees (separate copies so agents can work in parallel), and commit, push and pull request in one click.
- **The Vault page** (the planet button in the sidebar) shows your galaxy inside the app, with your notes, the hub and the companion.
- **Vault tools for every agent**: agents can search your notes and past AI conversations (`vault_search`, `vault_read`, `vault_list_notes`) and save new notes (`vault_write_note`). Ask things like "check my vault for how I set up the dev container" or "save this as a note in Projects".
- **`/council`** in any thread, as described above.
- **Local models** through Ollama, so a thread can run fully offline. See [Local models](#local-models).
- **Themes**, including Second Brain Galaxy (a star field) and Second Brain Aero (sky blue).

The app ships with the hub inside it. On first launch, if you don't already have Second Brain set up, it creates your vault in **Documents\Second Brain**, starts the hub in the background, and connects the vault tools to your agents. If you already use the hub (for example in `C:\SecondBrain`), the app uses that one instead.

## Getting started

You need **Windows 10 or 11** and at least one coding agent signed in. **[Claude Code](https://claude.com/claude-code)** is the main one: the hub, the companion and the council use it. The Codex CLI is optional.

### Option A: the app (easiest)

1. Download **`Second-Brain-x.y.z-x64.exe`** from the [latest release](https://github.com/Somniium/second-brain/releases/latest) and run it. Windows may say "Windows protected your PC" because the app isn't code-signed: click **More info**, then **Run anyway**.
2. Open **Second Brain** from the Start menu. The welcome page walks you through signing in to your agents.
3. Click the **planet** button in the sidebar to open your vault. Your galaxy lives in **Documents\Second Brain**.
4. Optional: in that folder, open the galaxy's **Companion setup**, then double-click **`start-companion.bat`** to put your companion on the desktop. This one needs [Node.js](https://nodejs.org) 22+ and downloads Electron (about 100 MB) on first run.

### Option B: just the hub

You also need **[Node.js](https://nodejs.org) 22+**. The galaxy runs on macOS and Linux too; voice, Discord texting and commands are Windows only.

1. Download this repository (Code, then Download ZIP) and unzip it somewhere permanent, such as `C:\SecondBrain`.
2. Double-click **`start.bat`**. Your browser opens the galaxy at `http://localhost:4173`.
3. Press **Companion setup** and fill it in.
4. Double-click **`start-companion.bat`** to put your companion on the desktop. The first run downloads Electron (about 100 MB).

If you install the app later, it finds this folder at `C:\SecondBrain` and uses it.

To start everything when you log in, add `pet\node_modules\electron\dist\electron.exe .` (run from the `pet` folder) to your startup script. The companion starts the Second Brain server on its own.

## Local models

Run agents on your own computer with [Ollama](https://ollama.com), free and offline.

1. Install Ollama, then download a model, for example `ollama pull qwen3:8b` (about 5 GB). Qwen3 handles agent work (editing files, running commands) well for its size. Gemma 4 (`ollama pull gemma4:e4b`) also supports tools; Gemma 3 does not, so use it only for text jobs.
2. In the app, open **Settings → Providers → Qwen Code**, turn it on, and add these environment variables:
   - `OPENAI_BASE_URL` = `http://localhost:11434/v1`
   - `OPENAI_API_KEY` = `ollama`
   - `OPENAI_MODEL` = `qwen3:8b`
3. Click **Refresh provider status** and pick it as the model in a thread. Add another Qwen Code provider with a different `OPENAI_MODEL` for each extra model.
4. Optional: to write thread titles and commit messages locally, add a generator under **Settings → Providers → Text generators** (Custom, base URL `http://localhost:11434/v1`), then choose it in **Settings → Threads → Text generation model**.

A model around 8B needs about 6 GB of graphics memory to run smoothly.

## Settings

`config.json` in your Second Brain folder:

| Key | What it does |
| --- | --- |
| `port` | The hub's port (default 4173). The app's Vault page expects 4173. |
| `commands` | Override the commands the hub runs, e.g. `{"claude": "claude -p", "codex": "codex exec --skip-git-repo-check --color never -"}` |
| `council` | Council members: `[{"name": "Claude", "command": "claude -p"}, {"name": "Codex", "command": "codex exec --skip-git-repo-check --color never -"}]` |
| `councilChair` | The command that writes the verdict (default: Claude) |
| `vault.includePersonal` | `true` lets app agents also search imported chat histories and companion chats (off by default) |
| `vault.connectApp` | `false` stops the hub from adding the vault tools to the app |
| `codeApp` | Path to the app, if it isn't in the usual install folder |

## How it works

```
 notes/*.md ──────────┐
 ~/.claude/projects ──┤                       ┌──> galaxy (public/index.html)
 ~/.codex/sessions ───┼──> server.js ─────────┤
 imports/ (chats) ────┘    127.0.0.1:4173     └──> companion (public/pet.html in an Electron window)
                              │
                              └── claude -p  (prompt on stdin, reply on stdout)
```

- **`server.js`** is the whole backend: about 1,100 lines, no dependencies. It indexes every source, links them, serves the pages, and runs `claude -p` or `codex exec` with the prompt on stdin, so no user text ever lands on a command line.
- **Each reply from the companion** is one `claude -p` call. The prompt holds the persona, a sample of the real messages for voice, the companion's memory, its running summary, the last 30 texts, and an automatic search of everything for what you just said.
- **Actions** come back as tagged lines (`REMEMBER:`, `SEND:`, `RUN:`, `SEARCH:` and so on) that the server parses, checks against your permissions, and either runs, asks you about with a card, or refuses. When a command or search finishes, its result goes back to the companion so it can tell you what happened, up to six steps before it waits for you.
- **The vault tools** are a small [MCP](https://modelcontextprotocol.io) server, `mcp/vault-mcp.js`. When the hub starts, it adds that server to the app's settings, so every agent session gets it. Search goes through the hub when it's running and falls back to the notes folder when it isn't.
- **The council** runs each member's command at the same time with the same prompt, then hands all the answers to the chair.
- **The desktop window** is a tiny Electron shell that loads the companion's page, resizes to what it's showing so it never blocks clicks, and walks itself along the taskbar.

## Privacy and safety

- **Local only.** The server binds to `127.0.0.1`, and every request is checked against the page's own origin. Nothing is uploaded by this app.
- **What does leave your computer:** when you text the companion or use the hub, the message and the context it needs go to Claude through Claude Code, exactly like anything you type into Claude Code yourself.
- **Permissions, three levels.** Texting Discord, opening things and running commands are each set to **ask**, **auto** or **off**. Out of the box, texting and opening ask first and commands are off.
- **Sensitive actions always ask**, whatever the setting: deleting, moving or overwriting files, closing programs, installing, downloading, or reading file contents.
- **Some things are never allowed:** disk tools, antivirus settings, deleting a drive or home folder, and saved logins, cookies or credential folders.
- **Honest by design.** However the personality is written, the companion tells the truth if you sincerely ask whether it's a real person, never asks you to pull away from people in your life, and steps out of character to point you to real help if you sound like you're in crisis.
- **Coding agents don't see your imported chats.** The vault tools only cover your notes and AI conversations unless you turn on `vault.includePersonal`.
- **Import with care.** Only import conversations you were part of, and think about how the other person would feel. A companion made from someone's messages is for you, not for passing as them to anyone else.

## Limitations

- The permission checks are pattern lists, not a sandbox. Keep commands on **ask** until you trust what your companion does with them.
- Recall is keyword search plus a summary capped at about 700 words. It finds things phrased roughly the way they were written, and small details fade from the summary over months, though the full texts stay saved and searchable.
- Claude app chats come in as summaries via **Sync Claude chats**, or in full from a Claude data export.
- Voice uses the Windows speech recognizer, which is solid on wake phrases and rough on long free speech.
- Discord texting drives the Discord desktop app with keystrokes, and automating a personal account is against Discord's terms.

## Project layout

| Path | What it is |
| --- | --- |
| `server.js` | The backend: indexing, search, the companion, permissions, voice |
| `public/index.html` | The galaxy |
| `public/pet.html` | The companion window |
| `public/setup.html` | The personality setup page |
| `pet/` | The Electron wrapper for the desktop window |
| `tools-*.ps1` | Windows helpers for voice and Discord |
| `mcp/vault-mcp.js` | The vault tools for app agents (search, read, list, save notes) |
| `notes/` | Your notes; folders become groups |
| `backups/notes/` | Earlier versions of notes you edited (created when you save) |
| `imports/` | Chat histories and Claude data exports |
| `persona.json`, `companion-*.json` | Your companion's personality, memory, texts and settings (created as you use it; ignored by git) |

## Building the app from source

The app's source is attached to each [release](https://github.com/Somniium/second-brain/releases) as `second-brain-app-source.zip`. It's a pnpm monorepo built with [Vite+](https://viteplus.dev):

```
vp i
vp run dist:desktop:win:x64
```

The installer lands in `release/`. The app bundles this repository's hub from `apps/desktop/resources/hub`; copy a newer hub there before building to update it.

## Credits

[second-brain-black-hole](https://github.com/williamwasen/second-brain-black-hole) by William Wasen for the galaxy, [Ollama](https://ollama.com) for local models, [Electron](https://www.electronjs.org) for the desktop window, [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) for Discord history, and [Claude Code](https://claude.com/claude-code) for every reply.

## License

[MIT](LICENSE)
