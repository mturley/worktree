const test = require('node:test');
const assert = require('node:assert/strict');
const { createApi } = require('../../src/pkjs/api');

function memStorage(initial) {
  const m = new Map(Object.entries(initial || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    keys: () => [...m.keys()],
    values: () => [...m.values()],
  };
}

function harness(initial) {
  const requests = [];
  const timers = [];
  const storage = memStorage(initial);
  const api = createApi({
    xhr: () => {
      const x = {
        headers: {},
        open(method, url) { x.method = method; x.url = url; },
        setRequestHeader(k, v) { x.headers[k] = v; },
        send(body) { x.body = body; },
        abort() { x.aborted = true; },
        status: 0,
        responseText: '',
        reply(status, body) {
          x.status = status;
          x.responseText = typeof body === 'string' ? body : JSON.stringify(body);
          x.onload();
        },
      };
      requests.push(x);
      return x;
    },
    storage,
    now: () => 0,
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length - 1; },
    clearTimeout: (id) => { if (timers[id]) timers[id].cleared = true; },
  });
  return { api, requests, timers, storage };
}

const CONFIG = JSON.stringify({ host: 'mac.local', port: '8476' });

test('login posts the password, stores only the token', async () => {
  const { api, requests, storage } = harness({ config: CONFIG });
  const p = api.login('mac.local', '8476', 'hunter2', 'Pebble Time 2');
  const x = requests[0];
  assert.equal(x.method, 'POST');
  assert.equal(x.url, 'https://mac.local:8476/api/smartwatch/login');
  assert.deepEqual(JSON.parse(x.body), { password: 'hunter2', device: 'Pebble Time 2' });
  x.reply(200, { api_version: 1, token: 'tok', handle: 'h', label: 'Pebble Time 2' });
  assert.deepEqual(await p, { label: 'Pebble Time 2' });
  assert.equal(storage.getItem('token'), 'tok');
  assert.ok(api.hasToken());
  for (const k of storage.keys()) assert.ok(!/password/i.test(k));
  for (const v of storage.values()) assert.ok(!v.includes('hunter2'));
  assert.deepEqual(JSON.parse(storage.getItem('config')), { host: 'mac.local', port: '8476' });
});

test('get sends the bearer token and the query', async () => {
  const { api, requests } = harness({ config: CONFIG, token: 'tok' });
  const p = api.get('/api/smartwatch/home', { limit: 20, q: 'a b' });
  const x = requests[0];
  assert.equal(x.method, 'GET');
  assert.equal(x.url, 'https://mac.local:8476/api/smartwatch/home?limit=20&q=a%20b');
  assert.equal(x.headers.Authorization, 'Bearer tok');
  x.reply(200, { ok: 1 });
  assert.deepEqual(await p, { ok: 1 });
});

test('post sends a JSON body', async () => {
  const { api, requests } = harness({ config: CONFIG, token: 'tok' });
  const p = api.post('/api/smartwatch/mark', { a: 1 });
  const x = requests[0];
  assert.equal(x.method, 'POST');
  assert.equal(x.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(x.body), { a: 1 });
  x.reply(200, {});
  await p;
});

test('401 forgets the token and rejects logged_out', async () => {
  const { api, requests, storage } = harness({ config: CONFIG, token: 'tok' });
  const p = api.get('/api/smartwatch/home');
  requests[0].reply(401, { error: 'login required' });
  await assert.rejects(p, (e) => e.code === 'logged_out' && e.status === 401);
  assert.equal(storage.getItem('token'), null);
  assert.equal(api.hasToken(), false);
});

test('network error rejects unreachable', async () => {
  const { api, requests } = harness({ config: CONFIG, token: 'tok' });
  const p = api.get('/x');
  requests[0].status = 0;
  requests[0].onerror();
  await assert.rejects(p, (e) => e.code === 'unreachable' && e.status === 0);
});

test('no answer within 10 s rejects unreachable and aborts', async () => {
  const { api, requests, timers } = harness({ config: CONFIG, token: 'tok' });
  const p = api.get('/x');
  assert.equal(timers[0].ms, 10000);
  timers[0].fn();
  await assert.rejects(p, (e) => e.code === 'unreachable');
  assert.ok(requests[0].aborted);
});

test('a reply clears the timer', async () => {
  const { api, requests, timers } = harness({ config: CONFIG, token: 'tok' });
  const p = api.get('/x');
  requests[0].reply(200, {});
  await p;
  assert.ok(timers[0].cleared);
});

test('409 rejects http with the server message', async () => {
  const { api, requests } = harness({ config: CONFIG, token: 'tok' });
  const p = api.post('/x', {});
  requests[0].reply(409, { error: 'changed' });
  await assert.rejects(p, (e) => e.code === 'http' && e.status === 409 && e.message === 'changed');
});

test('non-JSON error body still rejects http', async () => {
  const { api, requests } = harness({ config: CONFIG, token: 'tok' });
  const p = api.get('/x');
  requests[0].reply(502, '<html>bad gateway</html>');
  await assert.rejects(p, (e) => e.code === 'http' && e.status === 502);
});

test('forget removes the token', () => {
  const { api, storage } = harness({ config: CONFIG, token: 'tok' });
  api.forget();
  assert.equal(storage.getItem('token'), null);
});

test('a request with no config rejects unreachable without sending', async () => {
  const { api, requests } = harness({});
  await assert.rejects(api.get('/x'), (e) => e.code === 'unreachable');
  assert.equal(requests.length, 0);
});

test('config reports the saved server, with the default port', () => {
  assert.deepEqual(harness({ config: JSON.stringify({ host: 'mac.local', port: '9000' }) }).api.config(),
    { host: 'mac.local', port: '9000' });
  assert.deepEqual(harness({ config: JSON.stringify({ host: 'mac.local' }) }).api.config(),
    { host: 'mac.local', port: '8476' });
  assert.deepEqual(harness({}).api.config(), { host: '', port: '8476' });
});
