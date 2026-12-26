import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BotError, HttpError } from 'grammy';
import { createApi } from '../dist/api.js';
import { getMaskedConfig, restoreMaskedAuthTokens } from '../dist/config.js';
import { errorMessage } from '../dist/errors.js';

const TOKEN = '123456789:FAKE_TOKEN';

test('errorMessage leaves out the bot token nested in grammY errors', () => {
  const inner = new Error(`request to https://api.telegram.org/bot${TOKEN}/getMe failed`);
  const httpError = new HttpError("Network request for 'getMe' failed!", inner);
  const botError = new BotError(httpError, { api: { token: TOKEN } });
  assert.equal(errorMessage(httpError), "Network request for 'getMe' failed!");
  assert.ok(!errorMessage(botError).includes(TOKEN));
});

test('POST /api/permission rejects a non-numeric timeout and accepts numeric or absent ones', async (t) => {
  const forwarded = [];
  const app = createApi({
    mcpServer: { createRouter: () => (_req, _res, next) => next() },
    webPermissionService: {
      requestPermission: async (req) => {
        forwarded.push(req.timeout);
        return { queryId: req.queryId, decision: 'deny', timedOut: true };
      },
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));

  const post = async (timeout) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/permission`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ queryId: 'q1', toolName: 'Read', toolInput: { a: 1 }, timeout }),
    });
    await res.text();
    return res.status;
  };

  assert.equal(await post('<img src=x onerror=alert(1)>'), 400);
  assert.equal(await post(['<img src=x>']), 400);
  assert.deepEqual(forwarded, []);
  assert.equal(await post(30), 200);
  assert.equal(await post('30'), 200);
  assert.equal(await post(undefined), 200);
  assert.deepEqual(forwarded, [30, '30', undefined]);
});

const currentConfig = () => ({
  telegram: { botToken: TOKEN, mode: 'polling', accessMode: 'private', allowedUsers: [] },
  target: { transport: 'http', url: 'http://default:9090/mcp', tool: 'echo', params: {}, authToken: 'default-secret' },
  chatTargets: [
    { transport: 'http', url: 'http://chat:9090/mcp', tool: 'echo', params: {}, authToken: 'chat-secret', chatIds: ['1'] },
  ],
  server: { port: 9634 },
});

test('masked authTokens are restored while the target URL keeps its origin', () => {
  const current = currentConfig();
  const incoming = structuredClone(getMaskedConfig(current));
  assert.ok(!JSON.stringify(incoming).includes('-secret'));
  incoming.target.url = 'http://default:9090/other-path';
  // "Copy from default" in the Web UI copies the URL together with the reference.
  incoming.chatTargets.push({ ...incoming.target, chatIds: ['2'] });

  restoreMaskedAuthTokens(incoming, current);

  assert.equal(incoming.target.authToken, 'default-secret');
  assert.equal(incoming.chatTargets[0].authToken, 'chat-secret');
  assert.equal(incoming.chatTargets[1].authToken, 'default-secret');
});

test('masked authTokens are dropped when the target URL points at another origin', () => {
  const current = currentConfig();
  for (const url of ['http://evil:9090/mcp', 'http://default:9091/mcp', 'https://default:9090/mcp', 'not a url']) {
    const incoming = structuredClone(getMaskedConfig(current));
    incoming.target.url = url;
    incoming.chatTargets[0].url = url;
    incoming.chatTargets.push({ ...incoming.target, chatIds: ['2'] });

    restoreMaskedAuthTokens(incoming, current);

    assert.ok(!('authToken' in incoming.target), url);
    assert.ok(!('authToken' in incoming.chatTargets[0]), url);
    assert.ok(!('authToken' in incoming.chatTargets[1]), url);
  }
});

test('an authToken typed in again is kept when the target URL changes', () => {
  const current = currentConfig();
  const incoming = structuredClone(getMaskedConfig(current));
  incoming.target.url = 'http://new-server:9090/mcp';
  incoming.target.authToken = 'new-secret';

  restoreMaskedAuthTokens(incoming, current);

  assert.equal(incoming.target.authToken, 'new-secret');
});
