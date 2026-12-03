/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Claude Code's status line, in the terminal: Claude Code runs this command often with a JSON description of the
// session on stdin, and shows what it prints. Samlify's command keeps only the plan's limit numbers from it (limits.mjs)
// and then runs the person's own status line command, if they had one, with the same input, so what they see is what
// their own command prints, byte for byte. Without one it prints nothing. Any error: their command still runs, or
// nothing is printed. Never the network.
//
// Setup moves the person's own status line aside into statusline.json in Samlify's folder and puts this command in its
// place, keeping every other field of theirs (padding and the rest); uninstall puts theirs back exactly (install.mjs).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';
import { limitsFromStatus, noteLimits } from './limits.mjs';

export const STATUS_VERB = 'status-line';
export const savedFile = (dir = configDir()) => path.join(dir, 'statusline.json');
// Ours, of any version or folder.
export const isOurs = (command) => typeof command === 'string' && /samlify-connect\.mjs" status-line$/.test(command);

// The person's own status line as setup found it: an object, or null when they had none.
export function readSaved(dir = configDir()) {
  try {
    const s = JSON.parse(fs.readFileSync(savedFile(dir), 'utf8'));
    const p = s?.previous;
    return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
  } catch { return null; }
}

// Resolves with the exit code to leave with.
export function runStatusLine({ input, dir = configDir(), spawnImpl = spawn, env = process.env }) {
  try { noteLimits(limitsFromStatus(JSON.parse(input.toString('utf8'))), { dir }); } catch { /* not a status line input: nothing kept */ }
  const theirs = readSaved(dir)?.command;
  if (typeof theirs !== 'string' || !theirs.trim() || isOurs(theirs)) return Promise.resolve(0);
  // As Claude Code runs it (/bin/sh -c, measured on 2.1.334), with their output and errors going straight out.
  return new Promise((resolve) => {
    let child;
    try { child = spawnImpl(theirs, { shell: true, stdio: ['pipe', 'inherit', 'inherit'], env }); } catch { resolve(1); return; }
    child.once('error', () => resolve(1));
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    child.stdin.on('error', () => { /* it did not read its input */ });
    child.stdin.end(input);
  });
}
