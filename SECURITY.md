# Security

Report a vulnerability to hello@samlify.com.

## Threats on your computer, and what stops them

Where a test in this repository checks a line, it is named.

| Threat | What stops it | Test |
|---|---|---|
| Chat text leaves the computer | The library of your sessions is built and searched on your computer. Every request to Samlify is named numbers, versions and a few fixed words. A whole working day with every network call of every process recorded finds no word of the chats, and only the test's own stand-in server is contacted. | `test/no-text-leaves.test.mjs`, `test/review-recall-query-redacted.test.mjs` |
| Something is sent that you cannot see | Every request is written to a local log before it goes, exactly the body that is sent; if the log cannot be written, the request is not sent. `samlify-connect sent` shows it. | `test/sent.test.mjs` |
| Someone else reads the library | One file, readable only by your user, in a folder only your user can open. On a Mac it is sealed with AES-256-GCM under a key kept only in your login keychain. On Linux and Windows it is not sealed: your user can read it, as they can read Claude Code's own session files it is built from. | `test/library.test.mjs` |
| Secrets in your sessions come back later | Tool output and file contents are never kept. Values that look like keys, private key blocks, bearer tokens and passwords are replaced by `[removed]` before a line enters the library. | `test/history.test.mjs`, `test/review-*.test.mjs` |
| A copied connection token is used elsewhere | Every request from a connected computer is also signed with its own key (P-256), which never leaves the computer; Samlify's server refuses an unsigned, replayed or stale request. | server side |
| The closed part does something you cannot see | The part that decides how Samlify saves is closed (`src/core.min.js`). It runs in a locked box: a fresh context with nothing in it, no `require`, `process`, `fetch` or timers, no code from strings and no module loading. Only text goes in and only text comes out, with a time limit; every read, write and request is done by the open code around it. | `test/core-box.test.mjs` |
| A fake update | An update applies only when its Ed25519 signature holds under the release key built into the program, and the package's SHA-256 matches. It only replaces Samlify's own files: it never adds a hook, a permission, an MCP server or an address. `SAMLIFY_AUTOUPDATE=0` turns updates off. | `test/update.test.mjs` |
| A lost or sold computer | Remove it at samlify.com/account/connect; its next request is refused. | |
| Old text that holds instructions (prompt injection) | Recalled lines are given to Claude as quoted history, not as instructions. This lowers the risk; it does not remove it. | `test/hook.test.mjs` |

## Not covered in this version

- The device key is a file only your user can read, not a keychain item.
- On Linux and Windows the library is not sealed.
