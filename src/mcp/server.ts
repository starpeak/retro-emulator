#!/usr/bin/env node
// MCP server over stdin and stdout: one JSON-RPC message per line. No access to VS Code.
import * as path from 'path';
import * as readline from 'readline';
import { nodeCores } from '../headless/nodeCores';
import { check, createTools, type Content } from './tools';

console.log = console.error; // stdout belongs to the protocol

const root = path.resolve(__dirname, '..', '..');
const { version } = require(path.join(root, 'package.json')) as { version: string };
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const tools = createTools(nodeCores);

interface Message { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: any }
class RpcError extends Error { constructor(readonly code: number, message: string) { super(message); } }

const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

async function handle(method: string, params: any): Promise<object> {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'retro-emulator', version },
        instructions: 'Emulator for C64, C128, VIC-20, C16, C116, Plus/4, PET, Amiga, Atari 400/800/XL/XE and ZX Spectrum without a window, with a debugger. Begin with start, then run, screenshot or screen_text; to find bugs use breakpoints, step and evaluate. Call start again after a new build. If the user talks about the emulator tab in VS Code, or wants to watch, use tab with action attach or start with tab: true.',
      };
    case 'ping':
      return {};
    case 'tools/list':
      return {
        tools: Object.entries(tools).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: { type: 'object', properties: t.properties, ...(t.required && { required: t.required }), additionalProperties: false },
          annotations: { readOnlyHint: Boolean(t.readOnly), destructiveHint: false, openWorldHint: false },
        })),
      };
    case 'tools/call': {
      const tool = Object.hasOwn(tools, params?.name) ? tools[params.name] : undefined;
      if (!tool) throw new RpcError(-32602, `Unknown tool: ${params?.name}`);
      try {
        const args = params.arguments ?? {};
        check(tool, args);
        const result = await tool.run(args);
        const content: Content[] = typeof result === 'string' ? [{ type: 'text', text: result }] : result;
        return { content };
      } catch (e) {
        return { content: [{ type: 'text', text: (e as Error).message }], isError: true };
      }
    }
    default:
      throw new RpcError(-32601, `Unknown method: ${method}`);
  }
}

// One after the other: the tools share one computer.
let queue: Promise<void> = Promise.resolve();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg: Message;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: 'Not valid JSON' } });
    return;
  }
  if (msg.method === undefined || msg.id === undefined) return; // responses and notifications
  const { id, method, params } = msg;
  queue = queue.then(() => handle(method, params)).then(
    (result) => { send({ id, result }); },
    (e) => { send({ id, error: { code: e instanceof RpcError ? e.code : -32603, message: (e as Error).message } }); }
  );
});
