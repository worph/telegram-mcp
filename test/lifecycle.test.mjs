import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Api } from 'grammy';

// history.js reads HISTORY_PATH when it is first imported.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-mcp-test-'));
process.env.HISTORY_PATH = path.join(tmpDir, 'history.json');

const { createApi } = await import('../dist/api.js');
const { TelegramBot } = await import('../dist/bot.js');
const { flushHistory, recordMessage } = await import('../dist/history.js');
const { MCPClient } = await import('../dist/mcp-client.js');
const { PermissionService, WebPermissionService } = await import('../dist/permission-service.js');
const { createDiscoveryResponder } = createRequire(import.meta.url)('../mcp-announce.cjs');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const listen = async (t, handler) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
};

test('concurrent stop() calls share one stop, and a failing one still resets the state', async () => {
  const bot = new TelegramBot({});
  let stops = 0;
  bot.bot = {
    stop: async () => {
      stops++;
      await sleep(20);
      throw new Error('getUpdates failed');
    },
  };
  bot.status.running = true;

  const first = bot.stop();
  await bot.stop();
  assert.equal(bot.getBot(), null);
  assert.equal(bot.getStatus().running, false);
  await first;
  assert.equal(stops, 1);
});

test('a failing handler in webhook mode is contained and the update acknowledged', async (t) => {
  let secret;
  t.mock.method(Api.prototype, 'getMe', async () => ({ id: 1, is_bot: true, first_name: 'b', username: 'b' }));
  t.mock.method(Api.prototype, 'setMyCommands', async () => true);
  t.mock.method(Api.prototype, 'setWebhook', async (_url, opts) => {
    secret = opts.secret_token;
    return true;
  });
  const send = t.mock.method(Api.prototype, 'sendMessage', async () => {
    throw new Error('blocked');
  });

  const bot = new TelegramBot({
    telegram: {
      botToken: '123456789:FAKE_TOKEN',
      mode: 'webhook',
      webhookUrl: 'https://example.com/webhook',
      chatId: '1',
      accessMode: 'public',
      allowedUsers: [],
    },
    chatTargets: [],
  });
  await bot.start();

  const url = await listen(t, createApi({
    bot,
    mcpServer: { createRouter: () => (_req, _res, next) => next() },
  }));
  const res = await fetch(`${url}/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
    body: JSON.stringify({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1,
        chat: { id: 1, type: 'private', first_name: 'u' },
        from: { id: 1, is_bot: false, first_name: 'u' },
        text: '/start',
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      },
    }),
  });
  await res.text();
  assert.equal(send.mock.callCount(), 1);
  assert.equal(res.status, 200);
  assert.match(bot.getStatus().error, /blocked/);
});

test('a duplicate queryId is rejected while the Telegram prompt is being sent', async () => {
  const service = new PermissionService();
  let fail = true;
  const api = {
    sendMessage: async () => {
      await sleep(10);
      if (fail) throw new Error('send failed');
      return { message_id: 1 };
    },
    editMessageText: async () => true,
  };
  service.setBot({ getBot: () => ({ api }) });
  const req = { queryId: 'q', chatId: '1', toolName: 'Read', toolInput: {}, timeout: 5 };

  // A failed send releases the queryId.
  await assert.rejects(service.requestPermission(req), /send failed/);

  fail = false;
  const first = service.requestPermission(req);
  await assert.rejects(service.requestPermission(req), /already pending/);
  await sleep(50);
  assert.equal(await service.resolvePermission('q', 'allow'), true);
  assert.equal((await first).decision, 'allow');
});

test('a duplicate web queryId is rejected and the first request still settles', async () => {
  const service = new WebPermissionService();
  const res = Object.assign(new EventEmitter(), { setHeader() {}, flushHeaders() {}, write() {} });
  service.connectClient(res);
  const req = { queryId: 'q', toolName: 'Read', toolInput: {}, timeout: 5 };

  const first = service.requestPermission(req);
  await assert.rejects(service.requestPermission(req), /already pending/);
  assert.equal(service.resolvePermission('q', 'allow'), true);
  assert.equal((await first).decision, 'allow');
  res.emit('close');
});

test('disconnect() cancels a handshake in progress', async (t) => {
  let received;
  const initialize = new Promise((resolve) => { received = resolve; });
  const url = await listen(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body || '{}');
    if (msg.method !== 'initialize') {
      res.writeHead(req.method === 'POST' ? 202 : 405).end();
      return;
    }
    received();
    await sleep(100);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params.protocolVersion,
        capabilities: {},
        serverInfo: { name: 's', version: '1' },
      },
    }));
  });
  const client = new MCPClient({ url, tool: 't', transport: 'http', params: {} });

  const connecting = assert.rejects(client.connect());
  await initialize;
  await client.disconnect();
  await connecting;
  await sleep(150);
  assert.equal(client.isConnected(), false);

  // The client stays usable afterwards.
  await client.connect();
  assert.equal(client.isConnected(), true);
  await client.disconnect();
});

test('flushHistory() writes debounced messages immediately', async () => {
  recordMessage('1', { role: 'user', text: 'hello', date: 1 });
  await flushHistory();
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.HISTORY_PATH, 'utf-8')), [
    ['1', [{ role: 'user', text: 'hello', date: 1 }]],
  ]);
});

test('the discovery responder survives a host without multicast', async (t) => {
  t.mock.method(dgram.Socket.prototype, 'addMembership', () => {
    throw new Error('addMembership ENODEV');
  });
  const socket = createDiscoveryResponder({ name: 'x', description: '', tools: [], listenPort: 0 });
  await once(socket, 'listening');
  socket.close();
});
