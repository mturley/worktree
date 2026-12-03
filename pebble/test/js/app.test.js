const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/pkjs/app');
const { deviceName } = require('../../src/pkjs/device');

const HOME = {
  api_version: 1,
  activity: { unread: 12 },
  tasks: { open: 4, unread: 2 },
  resources: { count: 9, unread: 3 },
  cmux: true,
  type_filters: [
    { source: 'github', label: 'GitHub', items: [
      { key: 'pr.comments', label: 'Comments', types: [] },
      { key: 'pr.ci', label: 'CI', types: [] },
    ] },
    { source: 'jira', label: 'Jira', items: [{ key: 'jira.status', label: 'Status', types: [] }] },
  ],
};

// A fake api: get answers from `answers` (a value, or an Error-like object to reject with).
function fakeApi(opts) {
  opts = opts || {};
  const calls = [];
  return {
    calls,
    token: opts.token !== undefined ? opts.token : true,
    saved: opts.saved || { host: 'mac.local', port: '8476' },
    config() { return this.saved; },
    hasToken() { return this.token; },
    get(path, query) {
      calls.push(['get', path, query]);
      const a = opts.get;
      return a && a.reject ? Promise.reject(a.reject) : Promise.resolve(a);
    },
    post(path, body) {
      calls.push(['post', path, body]);
      return Promise.resolve({});
    },
    login(host, port, password, device) {
      calls.push(['login', host, port, password, device]);
      if (opts.login && opts.login.reject) return Promise.reject(opts.login.reject);
      this.token = true;
      this.saved = { host, port };
      return Promise.resolve({ label: 'x' });
    },
    forget() { this.token = false; },
  };
}

function setup(opts) {
  const api = fakeApi(opts);
  const sent = [];
  const app = createApp({ api, send: (d) => { sent.push(d); return Promise.resolve(); }, now: () => 0 });
  return { api, sent, app };
}

test('REQ_HOME sends the counts, then one dict per type filter, all with the REQ_ID', async () => {
  const { api, sent, app } = setup({ get: HOME });
  await app.handle({ REQ: 1, REQ_ID: 4 });
  assert.deepEqual(api.calls, [['get', '/api/smartwatch/home', undefined]]);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent[0], {
    REQ_ID: 4, HOME_ACT_UNREAD: 12, HOME_TASKS_OPEN: 4, HOME_TASKS_UNREAD: 2,
    HOME_RES_COUNT: 9, HOME_RES_UNREAD: 3, HOME_CMUX: 1,
  });
  assert.deepEqual(sent.slice(1).map((d) => [d.REQ_ID, d.TF_INDEX, d.TF_GROUP, d.TF_LABEL]), [
    [4, 0, 'GitHub', 'Comments'], [4, 1, 'GitHub', 'CI'], [4, 2, 'Jira', 'Status'],
  ]);
  assert.deepEqual(app.typeKeys(), ['pr.comments', 'pr.ci', 'jira.status']);
});

test('REQ_HOME with no token answers ERR_NOT_CONFIGURED without calling the server', async () => {
  const { api, sent, app } = setup({ token: false, get: HOME });
  await app.handle({ REQ: 1, REQ_ID: 4 });
  assert.deepEqual(api.calls, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].REQ_ID, 4);
  assert.equal(sent[0].ERR_CODE, 4);
});

test('a 401 (logged_out) answers ERR_LOGGED_OUT', async () => {
  const { sent, app } = setup({ get: { reject: { code: 'logged_out', status: 401, message: 'logged out' } } });
  await app.handle({ REQ: 1, REQ_ID: 9 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].REQ_ID, 9);
  assert.equal(sent[0].ERR_CODE, 2);
});

test('an unreachable server answers ERR_UNREACHABLE', async () => {
  const { sent, app } = setup({ get: { reject: { code: 'unreachable', status: 0, message: 'timeout' } } });
  await app.handle({ REQ: 1, REQ_ID: 5 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ERR_CODE, 1);
});

test('an HTTP error carries the server message', async () => {
  const { sent, app } = setup({ get: { reject: { code: 'http', status: 500, message: 'db locked' } } });
  await app.handle({ REQ: 1, REQ_ID: 5 });
  assert.deepEqual(sent, [{ REQ_ID: 5, ERR_CODE: 3, ERR_TEXT: 'db locked' }]);
});

test('an unknown request kind answers an error, not silence', async () => {
  const { api, sent, app } = setup({ get: HOME });
  await app.handle({ REQ: 99, REQ_ID: 2 });
  assert.deepEqual(api.calls, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].REQ_ID, 2);
  assert.equal(sent[0].ERR_CODE, 3);
});

test('saving settings logs in, then answers the request the watch is waiting on', async () => {
  const { api, sent, app } = setup({ token: false, get: HOME });
  await app.handle({ REQ: 1, REQ_ID: 7 });
  assert.equal(sent[0].ERR_CODE, 4);
  sent.length = 0;
  await app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble Time 2');
  assert.deepEqual(api.calls[0], ['login', 'mac.local', '8476', 'pw', 'Pebble Time 2']);
  assert.equal(sent[0].REQ_ID, 7);
  assert.equal(sent[0].HOME_ACT_UNREAD, 12);
});

test('a failed login is reported to the request the watch is waiting on', async () => {
  const { sent, app } = setup({
    token: false, get: HOME, login: { reject: { code: 'http', status: 401, message: 'wrong password' } },
  });
  await app.handle({ REQ: 1, REQ_ID: 3 });
  sent.length = 0;
  await app.saveSettings({ host: 'mac.local', port: '8476', password: 'nope' }, 'Pebble');
  assert.deepEqual(sent, [{ REQ_ID: 3, ERR_CODE: 3, ERR_TEXT: 'wrong password' }]);
});

test('settings saved without a password keep the token and re-answer a failed request', async () => {
  const { api, sent, app } = setup({ get: HOME });
  api.token = false;
  await app.handle({ REQ: 1, REQ_ID: 3 });
  api.token = true;
  sent.length = 0;
  api.calls.length = 0;
  await app.saveSettings({ host: 'mac.local', port: '8476', password: '' }, 'Pebble');
  assert.deepEqual(api.calls, [['get', '/api/smartwatch/home', undefined]]);
  assert.equal(sent[0].REQ_ID, 3);
});

test('a request already answered is not answered again after a settings save', async () => {
  const { api, sent, app } = setup({ get: HOME });
  await app.handle({ REQ: 1, REQ_ID: 3 });
  sent.length = 0;
  api.calls.length = 0;
  await app.saveSettings({ host: 'mac.local', port: '8476', password: '' }, 'Pebble');
  assert.deepEqual(api.calls, []);
  assert.deepEqual(sent, []);
  // A login with a password does not answer it again either.
  await app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble');
  assert.deepEqual(api.calls.map((c) => c[0]), ['login']);
  assert.deepEqual(sent, []);
});

test('a new host or port without a password is refused and keeps the old settings', async () => {
  for (const changed of [{ host: 'other.local', port: '8476' }, { host: 'mac.local', port: '9000' }]) {
    const { api, sent, app } = setup({ get: HOME });
    await app.handle({ REQ: 1, REQ_ID: 6 });
    sent.length = 0;
    api.calls.length = 0;
    await app.saveSettings(Object.assign({ password: '' }, changed), 'Pebble');
    assert.deepEqual(api.calls, []);
    assert.equal(api.token, true);
    assert.deepEqual(api.saved, { host: 'mac.local', port: '8476' });
    assert.deepEqual(sent, [{ REQ_ID: 6, ERR_CODE: 3, ERR_TEXT: 'Enter the password to switch servers' }]);
  }
});

test('saving settings before the watch asked anything sends nothing', async () => {
  const { sent, app } = setup({ token: false, get: HOME });
  await app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble');
  assert.deepEqual(sent, []);
});

test('deviceName', () => {
  assert.equal(deviceName({ model: 'pebble_time_2_black' }), 'Pebble Time 2');
  assert.equal(deviceName({ model: 'pebble_time_2' }), 'Pebble Time 2');
  assert.equal(deviceName({ model: 'pebble_time_round_14mm' }), 'pebble time round 14mm');
  assert.equal(deviceName(null), 'Pebble');
  assert.equal(deviceName(undefined), 'Pebble');
  assert.equal(deviceName({}), 'Pebble');
});
