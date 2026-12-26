import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BotError, HttpError } from 'grammy';
import { createApi } from '../dist/api.js';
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
