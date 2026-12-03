/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Minimal MCP server over stdio (JSON-RPC 2.0, one JSON message per line).
// No dependencies. Holds no script code and no prompts: each tool call runs the
// tool (tools.mjs) and only its short text comes back.

import { createInterface } from 'node:readline';

export const PROTOCOL_VERSION = '2025-06-18';

export function createMcpServer({ name, version, tools, write }) {
  const byName = new Map(tools.map((t) => [t.name, t]));

  function reply(id, result) {
    write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }
  function fail(id, code, message) {
    write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
  }

  async function handle(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && msg.id !== undefined) fail(msg.id, -32600, 'Invalid request');
      return;
    }
    const isNotification = msg.id === undefined || msg.id === null;
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion;
        return reply(msg.id, {
          protocolVersion: typeof asked === 'string' ? asked : PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name, version },
        });
      }
      case 'ping':
        return isNotification ? undefined : reply(msg.id, {});
      case 'tools/list':
        return reply(msg.id, {
          tools: tools.map(({ name: n, description, inputSchema }) => ({ name: n, description, inputSchema })),
        });
      case 'tools/call': {
        const tool = byName.get(msg.params?.name);
        if (!tool) return fail(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
        let text;
        let isError = false;
        try {
          text = await tool.call(msg.params?.arguments ?? {});
        } catch (err) {
          // Only our own short message goes back, never a stack or a server body.
          text = String(err?.publicMessage || 'Samlify could not answer right now.');
          isError = true;
        }
        return reply(msg.id, { content: [{ type: 'text', text }], isError });
      }
      default:
        if (isNotification) return undefined; // notifications/initialized and friends
        return fail(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }

  return { handle };
}

export function serveStdio(opts) {
  const server = createMcpServer({ ...opts, write: (s) => process.stdout.write(s) });
  const rl = createInterface({ input: process.stdin });
  const pending = new Set();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const p = server.handle(msg).finally(() => pending.delete(p));
    pending.add(p);
  });
  rl.on('close', async () => {
    await Promise.allSettled([...pending]);
    process.exit(0);
  });
  return server;
}
