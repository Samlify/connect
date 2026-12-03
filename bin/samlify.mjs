#!/usr/bin/env node
/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// samlify: runs your own `claude` in this terminal, with every argument passed through, and saves underneath
// when Samlify's server says so. The code is in samlify-connect.mjs (wrapMain), so
// the shipped package is one bundle and this file stays two lines.
globalThis.samlifyWrap = true;
await import('./samlify-connect.mjs');
