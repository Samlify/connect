/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The device key, the same scheme as Samlify for Mac's own device key: P-256, and every
// request signed over "samlify-device-v1\n<path>\n<time ms>\n<sha256 hex of body>",
// DER, base64url, in x-samlify-device-time and x-samlify-device-signature.
//
// The private key stays in a file only this user can read, in this user's own config
// folder. It never leaves the machine; only the public key is sent, once, when pairing.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VERSION = 'samlify-device-v1';
export const TIME_HEADER = 'x-samlify-device-time';
export const SIGNATURE_HEADER = 'x-samlify-device-signature';

export function configDir(env = process.env) {
  if (env.SAMLIFY_CONNECT_HOME) return env.SAMLIFY_CONNECT_HOME;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Samlify', 'connect');
  if (process.platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Samlify', 'connect');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'samlify', 'connect');
}

const fileOf = (dir) => path.join(dir, 'device.json');

// Raw public key as the engine reads it: base64url of 65 bytes X9.63 (0x04, x, y).
export function publicKeyString(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return raw.toString('base64url');
}

export function createDevice() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    deviceKey: publicKeyString(publicKey),
    token: null,
    engine: null,
  };
}

// The device, or null when there is none or the file is not one we wrote.
export function loadDevice(dir = configDir()) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data.privateKeyPem !== 'string' || typeof data.deviceKey !== 'string') return null;
  return data;
}

export function saveDevice(device, dir = configDir()) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = fileOf(dir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(device, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, fileOf(dir));
}

export function signedText(urlPath, time, body) {
  const hash = crypto.createHash('sha256').update(body).digest('hex');
  return Buffer.from(`${VERSION}\n${urlPath}\n${time}\n${hash}`, 'utf8');
}

export function signHeaders(device, urlPath, body, now = Date.now()) {
  const time = String(Math.trunc(now));
  const key = crypto.createPrivateKey(device.privateKeyPem);
  const sig = crypto.sign('sha256', signedText(urlPath, time, body), { key, dsaEncoding: 'der' });
  return { [TIME_HEADER]: time, [SIGNATURE_HEADER]: sig.toString('base64url') };
}
