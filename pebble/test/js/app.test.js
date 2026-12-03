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

// ---------- REQ_LIST ----------

function rows(n, from) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = (from || 0) + i;
    out.push({ id: 'e' + k, title: 'T' + k, sub: 'S' + k, ts: 1000 + k, unread: true, kind: 'P' });
  }
  return out;
}

// An api whose get answers each path from a queue of pages.
function listSetup(pages) {
  const api = fakeApi();
  api.get = function(path, query) {
    api.calls.push(['get', path, query]);
    const q = pages[path] || [];
    return Promise.resolve(q.length ? q.shift() : { rows: [], next: '' });
  };
  const sent = [];
  const app = createApp({ api, send: (d) => { sent.push(d); return Promise.resolve(); }, now: () => 0 });
  return { api, sent, app };
}

test('REQ_LIST activity page 0 queries the filters and sends the rows, then END_MORE', async () => {
  const { api, sent, app } = listSetup({
    '/api/smartwatch/activity': [{ rows: rows(3), next: 'c1' }],
  });
  await app.handle({ REQ: 2, REQ_ID: 11, LIST: 1, FILTERS: 1, TYPES: 0, PAGE: 0 });
  assert.deepEqual(api.calls, [['get', '/api/smartwatch/activity', { unread_only: '1', limit: '20' }]]);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent.slice(0, 3).map((d) => [d.REQ_ID, d.ROW_INDEX, d.ROW_TITLE]),
    [[11, 0, 'T0'], [11, 1, 'T1'], [11, 2, 'T2']]);
  assert.deepEqual(sent[3], { REQ_ID: 11, END_COUNT: 3, END_MORE: 1 });
});

test('REQ_LIST page 1 passes before = the previous next, and indexes continue', async () => {
  const { api, sent, app } = listSetup({
    '/api/smartwatch/activity': [{ rows: rows(2), next: 'c1' }, { rows: rows(2, 2), next: '' }],
  });
  await app.handle({ REQ: 2, REQ_ID: 1, LIST: 1, FILTERS: 2, TYPES: 0, PAGE: 0 });
  sent.length = 0;
  await app.handle({ REQ: 2, REQ_ID: 2, LIST: 1, FILTERS: 2, TYPES: 0, PAGE: 1 });
  assert.deepEqual(api.calls[1],
    ['get', '/api/smartwatch/activity', { humans_only: '1', limit: '20', before: 'c1' }]);
  assert.deepEqual(sent.map((d) => d.ROW_INDEX).filter((i) => i !== undefined), [2, 3]);
  assert.deepEqual(sent[sent.length - 1], { REQ_ID: 2, END_COUNT: 4, END_MORE: 0 });
});

test('REQ_LIST passes the type filter keys from the last home', async () => {
  const { api, app } = listSetup({ '/api/smartwatch/home': [HOME] });
  await app.handle({ REQ: 1, REQ_ID: 1 });
  await app.handle({ REQ: 2, REQ_ID: 2, LIST: 1, FILTERS: 0, TYPES: 5, PAGE: 0 });
  assert.deepEqual(api.calls[1][2], { types: 'pr.comments,jira.status', limit: '20' });
});

test('REQ_LIST tasks and resources read their routes', async () => {
  const { api, sent, app } = listSetup({
    '/api/smartwatch/tasks': [{ rows: rows(2), next: '' }],
    '/api/smartwatch/resources': [{ rows: rows(1), next: '' }],
  });
  await app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, FILTERS: 1, TYPES: 0, PAGE: 0 });
  await app.handle({ REQ: 2, REQ_ID: 2, LIST: 3, FILTERS: 1, TYPES: 0, PAGE: 0 });
  assert.deepEqual(api.calls.map((c) => c[1]), ['/api/smartwatch/tasks', '/api/smartwatch/resources']);
  assert.deepEqual(sent.filter((d) => d.END_COUNT !== undefined),
    [{ REQ_ID: 1, END_COUNT: 2, END_MORE: 0 }, { REQ_ID: 2, END_COUNT: 1, END_MORE: 0 }]);
});

test('REQ_LIST resource activity splits the remembered resource id on the first colon', async () => {
  const res = [{ id: 'pr:o/r#1', title: 'PR', sub: '', ts: 1, unread: false, kind: 'P' },
    { id: 'slack:C1:123.4', title: 'Thread', sub: '', ts: 2, unread: true, kind: 'S' }];
  const { api, app } = listSetup({
    '/api/smartwatch/resources': [{ rows: res, next: '' }],
    '/api/smartwatch/activity': [{ rows: rows(1), next: 'c9' }, { rows: rows(1, 1), next: '' }],
  });
  await app.handle({ REQ: 2, REQ_ID: 1, LIST: 3, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await app.handle({ REQ: 2, REQ_ID: 2, LIST: 4, FILTERS: 1, TYPES: 0, PAGE: 0, INDEX: 1 });
  assert.deepEqual(api.calls[1],
    ['get', '/api/smartwatch/activity', { unread_only: '1', limit: '20', type: 'slack', id: 'C1:123.4' }]);
  await app.handle({ REQ: 2, REQ_ID: 3, LIST: 4, FILTERS: 1, TYPES: 0, PAGE: 1, INDEX: 1 });
  assert.deepEqual(api.calls[2][2],
    { unread_only: '1', limit: '20', before: 'c9', type: 'slack', id: 'C1:123.4' });
});

test('REQ_LIST resource activity for an unknown row answers an error', async () => {
  const { api, sent, app } = listSetup({});
  await app.handle({ REQ: 2, REQ_ID: 4, LIST: 4, FILTERS: 0, TYPES: 0, PAGE: 0, INDEX: 7 });
  assert.deepEqual(api.calls, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ERR_CODE, 3);
});

test('a late page-0 request replaces the remembered rows and restarts the indexes', async () => {
  const { sent, app } = listSetup({
    '/api/smartwatch/activity': [
      { rows: rows(2), next: 'c1' }, { rows: rows(2, 2), next: 'c2' }, { rows: rows(1, 10), next: '' },
    ],
  });
  await app.handle({ REQ: 2, REQ_ID: 1, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await app.handle({ REQ: 2, REQ_ID: 2, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 1 });
  assert.equal(app.listRows(1).length, 4);
  sent.length = 0;
  await app.handle({ REQ: 2, REQ_ID: 3, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 0 });
  assert.deepEqual(sent.map((d) => d.ROW_INDEX).filter((i) => i !== undefined), [0]);
  assert.deepEqual(app.listRows(1).map((r) => r.id), ['e10']);
});

test('REQ_LIST sends at most the 100 rows the watch keeps', async () => {
  const { sent, app } = listSetup({ '/api/smartwatch/tasks': [{ rows: rows(130), next: '' }] });
  await app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, FILTERS: 0, TYPES: 0, PAGE: 0 });
  assert.equal(sent.filter((d) => d.ROW_INDEX !== undefined).length, 100);
  assert.deepEqual(sent[sent.length - 1], { REQ_ID: 1, END_COUNT: 100, END_MORE: 0 });
});

test('an older list answer arriving after a newer one is dropped: no dicts, rows unchanged', async () => {
  const api = fakeApi();
  const pending = [];
  api.get = function(path, query) {
    api.calls.push(['get', path, query]);
    return new Promise((resolve) => pending.push(resolve));
  };
  const sent = [];
  const app = createApp({ api, send: (d) => { sent.push(d); return Promise.resolve(); }, now: () => 0 });
  // Page 0 so a page 1 has something to continue.
  const p0 = app.handle({ REQ: 2, REQ_ID: 1, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await new Promise((r) => setImmediate(r));
  pending.shift()({ rows: rows(2), next: 'c1' });
  await p0;
  sent.length = 0;
  const p1 = app.handle({ REQ: 2, REQ_ID: 2, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 1 });
  const p2 = app.handle({ REQ: 2, REQ_ID: 3, LIST: 1, FILTERS: 1, TYPES: 0, PAGE: 0 });
  await new Promise((r) => setImmediate(r));
  const [answerPage1, answerReload] = pending.splice(0);
  answerReload({ rows: rows(1, 50), next: '' });
  await p2;
  answerPage1({ rows: rows(2, 2), next: 'c2' });
  await p1;
  assert.deepEqual(app.listRows(1).map((r) => r.id), ['e50']);
  assert.ok(sent.every((d) => d.REQ_ID === 3), 'nothing sent for the stale page 1');
});

test('two overlapping page-0 reloads keep only the newest', async () => {
  const api = fakeApi();
  const pending = [];
  api.get = function(path, query) {
    api.calls.push(['get', path, query]);
    return new Promise((resolve) => pending.push(resolve));
  };
  const sent = [];
  const app = createApp({ api, send: (d) => { sent.push(d); return Promise.resolve(); }, now: () => 0 });
  const a = app.handle({ REQ: 2, REQ_ID: 1, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 0 });
  const b = app.handle({ REQ: 2, REQ_ID: 2, LIST: 1, FILTERS: 1, TYPES: 0, PAGE: 0 });
  await new Promise((r) => setImmediate(r));
  const [first, second] = pending.splice(0);
  second({ rows: rows(1, 7), next: '' });
  await b;
  first({ rows: rows(3), next: 'x' });
  await a;
  assert.deepEqual(app.listRows(1).map((r) => r.id), ['e7']);
  assert.ok(sent.every((d) => d.REQ_ID === 2));
});

test('a later page with no remembered list (PKJS restarted) answers an error', async () => {
  const { api, sent, app } = listSetup({});
  await app.handle({ REQ: 2, REQ_ID: 5, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 2 });
  assert.deepEqual(api.calls, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].REQ_ID, 5);
  assert.equal(sent[0].ERR_CODE, 3);
});

test('a type filter before any home fetches the home first for the type keys, sending only the list', async () => {
  const { api, sent, app } = listSetup({
    '/api/smartwatch/home': [HOME],
    '/api/smartwatch/activity': [{ rows: rows(1), next: '' }],
  });
  await app.handle({ REQ: 2, REQ_ID: 8, LIST: 1, FILTERS: 0, TYPES: 2, PAGE: 0 });
  assert.deepEqual(api.calls.map((c) => c[1]), ['/api/smartwatch/home', '/api/smartwatch/activity']);
  assert.deepEqual(api.calls[1][2], { types: 'pr.ci', limit: '20' });
  assert.ok(sent.every((d) => d.HOME_ACT_UNREAD === undefined && d.TF_INDEX === undefined));
  assert.deepEqual(sent[sent.length - 1], { REQ_ID: 8, END_COUNT: 1, END_MORE: 0 });
});
