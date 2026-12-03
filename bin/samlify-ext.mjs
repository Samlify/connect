#!/usr/bin/env node
/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// samlify-ext: what the Claude Code extension in VS Code and Cursor starts (through the launcher setup writes, see
// src/editors.mjs) as `samlify-ext <its claude> <arguments>`. The code is in samlify-connect.mjs (extMain), so the
// shipped package is one bundle and this file stays two lines.
globalThis.samlifyExt = true;
await import('./samlify-connect.mjs');
