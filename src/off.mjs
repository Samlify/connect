/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Where Samlify stays out (4 December 2026). `samlify-connect pause` turns it off everywhere until `resume`; `exclude
// <folder>` turns it off for one project and the folders under it. Off means plain Claude Code: no save decision, no
// history added to a prompt, nothing of that project read into the library on this computer (library.mjs) or searched.
// Both live in Samlify's folder, readable only by this user. A list that is there but cannot be read counts as
// everything excluded: it fails closed.

import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';

const listFile = (env) => path.join(configDir(env), 'exclusions.json');
const pauseFile = (env) => path.join(configDir(env), 'paused');
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export const paused = (env = process.env) => fs.existsSync(pauseFile(env));

// { paths } (absolute, as excluded) or { broken: true }.
export function exclusions(env = process.env) {
  let text;
  try { text = fs.readFileSync(listFile(env), 'utf8'); } catch (err) { return err?.code === 'ENOENT' ? { paths: [] } : { broken: true }; }
  try {
    const p = JSON.parse(text)?.paths;
    if (Array.isArray(p) && p.every((x) => typeof x === 'string' && path.isAbsolute(x))) return { paths: p };
  } catch { /* broken */ }
  return { broken: true };
}

// The list as one string, kept in the library: a library built under another list is not searched, and is built again.
export const exKey = (ex) => (ex.broken ? null : [...ex.paths].sort().join('\n'));

// Whether a folder is excluded. A folder that is not known while a list exists counts as excluded.
export function excluded(cwd, ex = exclusions()) {
  if (ex.broken) return true;
  if (!ex.paths.length) return false;
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return true;
  const roots = ex.paths.flatMap((p) => [p, real(p)]);
  return [path.resolve(cwd), real(cwd)].some((c) => roots.some((r) => c === r || c.startsWith(r.endsWith(path.sep) ? r : r + path.sep)));
}

function write(env, file, text) {
  fs.mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file + '.tmp', text, { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

// Adds (on true) or takes out a folder; returns the list as it is now. Throws when the list cannot be read or written.
export function setExcluded(folder, on, env = process.env) {
  const ex = exclusions(env);
  if (ex.broken) throw new Error('list');
  const p = path.resolve(folder);
  const paths = ex.paths.filter((x) => x !== p && x !== real(folder));
  if (on) paths.push(real(folder));
  write(env, listFile(env), JSON.stringify({ paths }));
  return paths;
}

export function setPaused(on, env = process.env) {
  if (on) write(env, pauseFile(env), String(Date.now()));
  else fs.rmSync(pauseFile(env), { force: true });
}
