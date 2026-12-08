# Samlify Connect

**Your Claude plan, about twice as far.** Measured on 30 days of the founder's own work in Claude Code: the same work used 47% of the plan with Samlify Connect.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/usage.svg">
    <img alt="AI plan usage. Without Samlify: 100% used. With Samlify: 47% used, for the same work." src="assets/usage-light.svg" width="100%">
  </picture>
</p>

<p align="center"><sub>SUPPORTED BY</sub></p>
<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/hetch.svg"><img alt="HETCH" src="assets/hetch-light.svg" height="40"></picture>
  &nbsp;&nbsp;&nbsp;
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/cloudflare.svg"><img alt="Cloudflare for Startups" src="assets/cloudflare-light.svg" height="24"></picture>
  &nbsp;&nbsp;&nbsp;
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/posthog.svg"><img alt="PostHog for Startups" src="assets/posthog-light.svg" height="24"></picture>
  &nbsp;&nbsp;&nbsp;
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/aws.svg"><img alt="AWS Activate" src="assets/aws-light.svg" height="30"></picture>
</p>
<p align="center"><sub>HETCH · Cloudflare for Startups · PostHog for Startups · AWS Activate</sub></p>

Samlify Connect plugs into Claude Code. You keep working exactly as before; your plan lasts longer, and before each prompt Claude gets the few lines of your own earlier sessions that answer it.

Your chats never leave your computer. Everything that reads your data or sends anything is here for you, and for your AI, to read.

## Install

```
npx -y -p https://samlify.com/connect/samlify-connect.tgz samlify-connect setup
```

Your browser opens, you sign in at samlify.com and press one button. Claude Code opens when it is done.

- Works with Claude Code in the terminal, in VS Code, in Cursor and in other editors built on VS Code (Windsurf, VSCodium, Antigravity and the like) that have the Claude Code extension.
- Needs Node 22 or newer, Claude Code, and a Samlify subscription (7 days free).
- Undo: `samlify-connect uninstall` takes it all out of Claude Code again.

## Check your own number

The 47% is one person's work. Yours will differ, so Samlify Connect counts it on your computer, from Claude Code's own counts:

```
samlify-connect saving
```

```
This week: would have used 1,240,000, used 610,000. Your plan went 2.0 times as far.
```

(An example of the format, not a promise.) Until there is a saving to count, it says so. It never shows a number it could not count.

## What leaves your computer

Only these, and nothing else:

| When | What is sent to samlify.com |
|---|---|
| You sign in | Your account email, typed by you on samlify.com, as on any website. |
| You connect this computer | While you sign in, a check every 2 seconds whether you are done (with the random sign-in id and secret samlify.com gave this terminal). Then a one-time code, this computer's public key, and the computer's name. |
| While you work | Three numbers and a yes or no about the current session: its size now, its size at its start, how many messages you typed, and whether it continues an earlier one. Samlify answers with its save decision. |
| In the background | Counts and versions: Samlify Connect's version and your operating system (once); how many sessions and messages since the last report (at most hourly); an empty request asking whether your plan is active (at most hourly); the week's and today's numbers behind `saving`, with the Claude Code version; your Claude plan's reset times and percent used as Claude Code shows them, with your time zone offset. |
| Update checks | A request for the newest version and, when there is one, its download. Nothing in the body. |
| The menu bar (Mac, only if you say yes) | One download of the menu bar app. Nothing in the body. The app itself sends nothing. |

Every request also has the program's name in its headers and, once this computer is connected, a signature and a token that prove it is this computer.

**Never: your chats, prompts, Claude's answers, file names, folder names or code.** The library of your earlier sessions is built and searched on your computer, in a file only your user can read (on a Mac, sealed with a key in your login keychain). `samlify-connect forget` deletes it.

### Every request, field by field

All requests go to `https://samlify.com` over HTTPS, as JSON (`POST`) or plain `GET`. This is the whole list; the code has no other address.

| Request | Body, exactly these fields | Answer |
|---|---|---|
| `POST /account/api/connect/session` (setup) | `{}` | a random sign-in id and secret for this terminal, and a short check code shown on both screens |
| `POST /account/api/connect/session/poll` (setup, every 2 s while you sign in) | `pair`, `secret` (the two values above) | ready or not yet; when ready, a one-time code |
| `POST /account/api/connect/pair` (setup) | `code` (one-time), `deviceKey` (this computer's public key), `name` (the computer's name) | a token for this computer |
| `POST /account/api/connect/save` (each prompt, only under the `samlify` command) | `session.size`, `session.start`, `session.turns` (whole numbers), `session.continued` (true or false) | whether to save now, the fewest messages before the next save, and three limits for the note: how many earlier asks, last turns and characters it may hold |
| `POST /account/api/connect/usage`, `event: "setup"` (once) | `client` (this version), `os` (`darwin`, `linux` or `win32`) | nothing used |
| `POST /account/api/connect/usage`, `event: "active"` (at most hourly) | `client`, `sessions`, `messages` (counts) | nothing used |
| `POST /account/api/connect/usage`, `event: "saving"` | `client`, `claude` (the Claude Code version), `used`, `without`, `measured`, `saves`, `day_used`, `day_without`, `day_measured`, `day_saves`, `times` (numbers) | nothing used |
| `POST /account/api/connect/usage`, `event: "limits"` | `client`, `seven_day_resets_at`, `seven_day_used_pct`, `five_hour_resets_at`, `five_hour_used_pct`, `tz_offset_min` (numbers, as Claude Code shows them) | nothing used |
| `POST /account/api/connect/plan` (at most hourly) | `{}` | whether your plan is active |
| `POST /account/api/connect/redeem` (only when you run `redeem`) | `code` (the code you typed) | whether it was added, and your lifetime plan |
| `GET /connect/latest.json`, then `GET /connect/samlify-connect-<version>.tgz` | none | the newest version, its SHA-256 and signature; the package |
| `GET /connect/samlify-menubar-<hash>.zip` (only when you say yes to the menu bar) | none | the menu bar app (at most 2 MB), installed only if its SHA-256 is the one in this package |

Headers: `content-type`, `user-agent` (`samlify-connect` and its copyright notice) and, from the `pair` request on, `x-samlify-device-time` and `x-samlify-device-signature` (a timestamp and this computer's signature over the path, time and body); once connected also `authorization` with this computer's token. No cookies.

The same list, in code: [`src/usage.mjs`](src/usage.mjs) builds every background report from named numbers, [`src/hook.mjs`](src/hook.mjs) sends the session numbers, and every request is written to the `sent` log by [`src/sent.mjs`](src/sent.mjs) before it goes, from the only four places that send: [`src/engine.mjs`](src/engine.mjs), the sign-in in [`bin/samlify-connect.mjs`](bin/samlify-connect.mjs), the update check in [`src/update.mjs`](src/update.mjs) and the menu bar download in [`src/menubar.mjs`](src/menubar.mjs).

### See every request yourself

```
samlify-connect sent
```

Every request this computer sent to Samlify, with its time and every number in it, read from a log written at each send. The log holds exactly the body that went out. If the log cannot be written, the request is not sent. Example:

```
2026-12-03 14:02:11  Save decision
  to https://samlify.com/account/api/connect/save
  session.size 182340
  session.start 41200
  session.turns 12
  session.continued false

2026-12-03 14:05:40  Usage numbers
  to https://samlify.com/account/api/connect/usage
  event "active"
  client "0.5.2"
  sessions 2
  messages 14
```

## Open, and closed

The part that decides how Samlify saves is closed. It runs in a locked box with no access to your files or the network. Everything that reads your data or sends anything is open here.

- **Open, in this repository:** setup and uninstall, the hooks, reading Claude Code's files, the library on your computer and its search, every request to Samlify and the `sent` log, the usage numbers, updates and their signature check, the `samlify` command and the editor wrapper, and the box itself ([`src/core-box.mjs`](src/core-box.mjs)).
- **Closed:** one file, [`src/core.min.js`](src/core.min.js), shipped minified as `bin/core.min.js`. It gets plain text and numbers from the open code and returns plain text; it has no file, network or module access. Four calls, all made from open code: the note a new session starts with (in: the session's own record lines from Claude Code's folder, the recall passages, the limits Samlify's server gave; out: the note, which the open code then redacts and cuts to length), the record a session continues from (in: that record's text; out: the new record's lines, which the open code checks and writes), and reading or, for the tests, writing the server's save answer. The box it runs in has no `require`, no `process`, no `fetch`, no timers and no way to load a module or run code from a string, and the open code around it does every read, write and request. [`test/core-box.test.mjs`](test/core-box.test.mjs) tries each way out and checks that the shipped file names none of them.

## Check it yourself

You do not have to trust us. Three ways, from quick to thorough.

**1. Ask your AI.** Clone this repository, open Claude Code (or any assistant) in it and ask:

> Read this repository and tell me exactly what leaves my computer when I use it: every network request, where it goes, and every field it sends. Then check whether any chat text, prompt, answer, file name, folder name or code could be in one.

**2. Watch it.** Run `samlify-connect sent` after a day of work. The test [`test/no-text-leaves.test.mjs`](test/no-text-leaves.test.mjs) runs a whole working day with every network call of every process recorded, and fails if any word of its test chats leaves a process. [`test/sent.test.mjs`](test/sent.test.mjs) checks that the `sent` log equals what actually left, request for request.

**3. Prove the package is this code.** Releases are signed. The installed program only accepts an update whose signature holds under the release key in [`src/update.mjs`](src/update.mjs), and so can you:

```
git clone <this repository's URL> samlify-connect && cd samlify-connect
git checkout v<version>          # the version samlify.com serves, see below
node scripts/verify-release.mjs --installed
```

It downloads `https://samlify.com/connect/latest.json`, checks its Ed25519 signature against the release key, downloads the package and checks its SHA-256 against the signed one, builds this checkout with `scripts/pack.mjs` and compares every file byte for byte, prints the SHA-256 of the closed core and checks it is the `src/core.min.js` in this checkout, and with `--installed` compares the copy on your computer too. The build is reproducible: we rebuilt the published 0.5.2 from this repository's v0.5.2 commit and got the same package, down to the SHA-256. (`scripts/pack.mjs` fetches esbuild 0.24.0 from npm the first time.)

By hand:

```
curl -s https://samlify.com/connect/latest.json        # version, sha256, signature
curl -sO https://samlify.com/connect/samlify-connect-<version>.tgz
shasum -a 256 samlify-connect-<version>.tgz            # must equal "sha256" above
node scripts/pack.mjs                                  # this checkout's sha256: the same
```

## Run the tests

```
npm test
```

Node 22 or newer. Python 3 for the terminal tests. No account needed; the tests use a local stand-in for samlify.com.

## Commands

| Command | What it does |
|---|---|
| `setup` | Connect this computer and add Samlify to Claude Code. |
| `redeem <code>` | Add an AppSumo lifetime code to your account: 1 code is Pro, 2 Max, 3 Ultra. |
| `saving` | This week's numbers, counted on this computer. |
| `sent` | Every request sent to Samlify (`--all` for the whole log). |
| `status` | Whether this computer is connected, the version, and whether Samlify is paused or off in any project. `status --json` gives the same as one line of JSON for a program to read: states and numbers only, never text from a chat. |
| `pause` | Turn Samlify off everywhere: Claude Code runs as if Samlify were not there, until `resume`. |
| `resume` | Turn Samlify on again. |
| `exclude <folder>` | Turn Samlify off for one project and every folder under it (the current folder if you give none). Its chats are taken out of the library on this computer, never go in again, and are never searched. Claude Code runs there as if Samlify were not there. |
| `include <folder>` | Turn Samlify on again for that project. Its chats go back into the library. |
| `exclusions` | The projects Samlify is off in. |
| `reader off` | Turn the reader off: your own model does all the searching and reading again. `reader on` turns it back on. |
| `menubar on` | On a Mac (macOS 13 or later), once the menu bar app is out (until then it says so): Samlify's mark in the menu bar. Click it for your Claude plan's usage, this week's result, and pause or resume. It reads only Samlify's own files and never uses the network. `menubar off` or `uninstall` takes it and its login item out. |
| `forget` | Delete the library on this computer. |
| `uninstall` | Take Samlify out of Claude Code and delete the library. Your own status line comes back as it was, and the reader is taken out. |

## The reader

Much of a session is searching and reading files before any change is made. Samlify adds a helper for that part: a Claude Code agent named `samlify-reader` that runs on Claude's smaller model, Haiku. Your session hands it broad searches, and it answers with short findings (file, line, one line on what is there) instead of whole files. The reading costs less, and less text piles up in your session.

- It can only read: its tools are Read, Grep and Glob. It cannot edit, write or run commands.
- Your own model, effort, mode and permissions stay exactly as you set them. The smaller model is named only in the helper's own file, `~/.claude/agents/samlify-reader.md`.
- Before your session changes a file, it reads that file itself. If it used the reader and tries to edit a file it never read, Samlify stops that one edit and asks it to read the file first.
- It is offered only where Samlify is on: not while paused, not in an excluded project.
- If you already have an agent named `samlify-reader`, Samlify leaves yours alone and adds nothing.
- `samlify-connect reader off` takes it out. `uninstall` takes it out too.

How much it saves depends on how you work. On the founder's own sessions we estimate a few percent of the plan, from Claude Code's own token counts on this computer. That is an estimate until a measured run backs it.

## When samlify.com cannot be reached

Your work goes on. Claude Code runs as usual, without the saving, and the history search still works, because the library is on your computer. Nothing waits more than a few seconds: after two requests in a row get no answer, Samlify stops asking for five minutes. Nothing is printed about it. The numbers in the background are sent later.

## What it never does

- It never sees your Claude login or your subscription, and it is not a proxy: it never sits between you and Anthropic.
- It never changes your model, effort, mode or permission, and never answers Claude Code's questions for you. The one model it names is for its own read-only helper (see The reader).
- It never deletes a session: `claude --resume` opens every earlier one as before.
- When anything is unsure, you get plain Claude Code.

## Security

See [SECURITY.md](SECURITY.md). Found something? hello@samlify.com.

## License

Source-available, not open source. You may read it, audit it, run its tests and build it to check it. Using it needs an active Samlify subscription. See [LICENSE](LICENSE).

Samlify is not affiliated with Anthropic. Claude and Claude Code are trademarks of Anthropic.
