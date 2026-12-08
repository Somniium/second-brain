# Second Brain

**A galaxy of everything you've written and talked through, with a desktop companion that remembers it all.**

Second Brain turns your notes, your Claude Code and Codex sessions, your Claude chats and an imported chat history into a 3D galaxy you can fly through, search and read. Beside it lives a small companion that sits on your desktop, texts you in a voice you give it, remembers what you tell it, and can do things on your computer when you ask.

Everything runs locally. There's no account, no server, no database and no build step: one Node file, a few HTML pages, and the Claude Code CLI you already have.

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

The black hole is a ray-marched Schwarzschild metric with a Doppler-beamed accretion disk, drawn in a single fragment shader.

### The companion

<img src="docs/companion.png" alt="The companion's chat window above a small bunny on the desktop" width="300" align="right">

- **A small always-on-top window** that strolls along the bottom of your screen, pops up with a line now and then, and notices when you've been away.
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

## Getting started

You need **Windows 10 or 11**, **[Node.js](https://nodejs.org) 22+**, and **[Claude Code](https://claude.com/claude-code)** installed and signed in. The Codex CLI is optional. The galaxy itself also runs on macOS and Linux; voice, Discord texting and commands are Windows only.

1. Download this repository (Code, then Download ZIP) and unzip it somewhere permanent, such as `C:\SecondBrain`.
2. Double-click **`start.bat`**. Your browser opens the galaxy at `http://localhost:4173`.
3. Press **Companion setup** and fill it in.
4. Double-click **`start-companion.bat`** to put your companion on the desktop. The first run downloads Electron (about 100 MB).

To start everything when you log in, add `pet\node_modules\electron\dist\electron.exe .` (run from the `pet` folder) to your startup script. The companion starts the Second Brain server on its own.

## How it works

```
 notes/*.md ──────────┐
 ~/.claude/projects ──┤                       ┌──> galaxy (public/index.html, three.js)
 ~/.codex/sessions ───┼──> server.js ─────────┤
 imports/ (chats) ────┘    127.0.0.1:4173     └──> companion (public/pet.html in an Electron window)
                              │
                              └── claude -p  (prompt on stdin, reply on stdout)
```

- **`server.js`** is the whole backend: about 1,100 lines, no dependencies. It indexes every source, links them, serves the pages, and runs `claude -p` or `codex exec` with the prompt on stdin, so no user text ever lands on a command line.
- **Each reply from the companion** is one `claude -p` call. The prompt holds the persona, a sample of the real messages for voice, the companion's memory, its running summary, the last 30 texts, and an automatic search of everything for what you just said.
- **Actions** come back as tagged lines (`REMEMBER:`, `SEND:`, `RUN:`, `SEARCH:` and so on) that the server parses, checks against your permissions, and either runs, asks you about with a card, or refuses. When a command or search finishes, its result goes back to the companion so it can tell you what happened, up to six steps before it waits for you.
- **The desktop window** is a tiny Electron shell that loads the companion's page, resizes to what it's showing so it never blocks clicks, and walks itself along the taskbar.

## Privacy and safety

- **Local only.** The server binds to `127.0.0.1`, and every request is checked against the page's own origin. Nothing is uploaded by this app.
- **What does leave your computer:** when you text the companion or use the hub, the message and the context it needs go to Claude through Claude Code, exactly like anything you type into Claude Code yourself.
- **Permissions, three levels.** Texting Discord, opening things and running commands are each set to **ask**, **auto** or **off**. Out of the box, texting and opening ask first and commands are off.
- **Sensitive actions always ask**, whatever the setting: deleting, moving or overwriting files, closing programs, installing, downloading, or reading file contents.
- **Some things are never allowed:** disk tools, antivirus settings, deleting a drive or home folder, and saved logins, cookies or credential folders.
- **Honest by design.** However the personality is written, the companion tells the truth if you sincerely ask whether it's a real person, never asks you to pull away from people in your life, and steps out of character to point you to real help if you sound like you're in crisis.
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
| `notes/` | Your notes; folders become groups |
| `imports/` | Chat histories and Claude data exports |
| `persona.json`, `companion-*.json` | Your companion's personality, memory, texts and settings (created as you use it; ignored by git) |

## Credits

[three.js](https://threejs.org) for the galaxy, [Electron](https://www.electronjs.org) for the desktop window, [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) for Discord history, and [Claude Code](https://claude.com/claude-code) for every reply.

## License

[MIT](LICENSE)
