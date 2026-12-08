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

// ---------- REQ_DETAIL and REQ_ACTION ----------

function detailSetup(pages, post) {
  const s = listSetup(pages);
  s.api.post = function(path, body) {
    s.api.calls.push(['post', path, body]);
    return post ? post(path, body) : Promise.resolve({ unread: false });
  };
  return s;
}

function markRows() {
  return [
    { id: 'e0', title: 'T0', sub: 'S0', ts: 1000, unread: true, kind: 'P', can_mark: true, mark_ts: '2026-01-01T00:00:00Z' },
    { id: 'e1', title: 'T1', sub: 'S1', ts: 1001, unread: false, kind: 'S', can_mark: false },
    { id: 'task:5', title: 'T2', sub: 'S2', ts: 1002, unread: true, kind: 'J', task_id: 7 },
    { id: 'e3', title: 'T3', sub: 'S3', ts: 1003, unread: true, kind: 'P', can_mark: true, mark_ts: '2026-03-03T00:00:00Z' },
  ];
}

async function openActivity(s) {
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 1, FILTERS: 0, TYPES: 0, PAGE: 0 });
  s.sent.length = 0;
  s.api.calls.length = 0;
}

test('REQ_DETAIL of an activity row asks GET /event and sends its title, sub, body and flags', async () => {
  const s = detailSetup({
    '/api/smartwatch/activity': [{ rows: markRows(), next: '' }],
    '/api/smartwatch/event': [{ id: 'e3', title: 'Full title', sub: 'octo · PR', ts: 5, unread: true,
      can_mark: true, mark_ts: '2026-04-04T00:00:00Z', kind: 'P', body: 'Hello body' }],
  });
  await openActivity(s);
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 1, INDEX: 3 });
  assert.deepEqual(s.api.calls, [['get', '/api/smartwatch/event', { id: 'e3' }]]);
  assert.deepEqual(s.sent, [{
    REQ_ID: 2, DETAIL_TITLE: 'Full title', DETAIL_SUB: 'octo · PR', DETAIL_BODY: 'Hello body',
    DETAIL_FLAGS: 1 | 2 | (80 << 8),
  }]);
});

test('REQ_DETAIL of an activity row with a task_id asks GET /task for that task', async () => {
  const s = detailSetup({
    '/api/smartwatch/activity': [{ rows: markRows(), next: '' }],
    '/api/smartwatch/task': [{ id: '7', kind: 'T', title: 'T7 Do it', sub: 'in progress', ts: 9, unread: false,
      description: 'Desc', subtasks_done: 1, subtasks_total: 3, open_blockers: 2, links: ['PR one', 'br'] }],
  });
  await openActivity(s);
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 1, INDEX: 2 });
  assert.deepEqual(s.api.calls, [['get', '/api/smartwatch/task', { id: '7' }]]);
  assert.equal(s.sent[0].DETAIL_TITLE, 'T7 Do it');
  assert.equal(s.sent[0].DETAIL_BODY, 'Desc\n\nSubtasks 1/3 · 2 blocked\n\nPR one\nbr');
  assert.equal(s.sent[0].DETAIL_FLAGS, 84 << 8);
});

test('REQ_DETAIL of a task row asks GET /task by the row id; no subtasks or blockers adds no line', async () => {
  const s = detailSetup({
    '/api/smartwatch/tasks': [{ rows: [{ id: '12', title: 'T12 x', sub: '', ts: 1, unread: false, kind: 'T' }], next: '' }],
    '/api/smartwatch/task': [{ kind: 'T', title: 'T12 x', sub: 'open', description: '', subtasks_total: 0, open_blockers: 0, links: [] }],
  });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, FILTERS: 0, TYPES: 0, PAGE: 0 });
  s.api.calls.length = 0;
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 2, INDEX: 0 });
  assert.deepEqual(s.api.calls, [['get', '/api/smartwatch/task', { id: '12' }]]);
  assert.equal(s.sent[s.sent.length - 1].DETAIL_BODY, '');
});

test('REQ_DETAIL for a row that is not remembered answers an error', async () => {
  const s = detailSetup({});
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 1, INDEX: 3 });
  assert.deepEqual(s.api.calls, []);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].ERR_CODE, 3);
});

test('REQ_ACTION ACT_READ posts the row id and mark_ts, then toasts with undo and the new flags', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.resolve({ unread: false, undo: { id: 'u1', summary: 'Marked read', expires_in: 10 } }));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 1 });
  assert.deepEqual(s.api.calls, [['post', '/api/smartwatch/event-read', { id: 'e0', ts: '2026-01-01T00:00:00Z' }]]);
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'Marked read', TOAST_UNDO: 1, UNDO_ACTION: 'Marked read', DETAIL_FLAGS: 2 | (80 << 8) }]);
  assert.equal(s.app.listRows(1)[0].unread, false);
});

test('REQ_ACTION ACT_UNREAD posts /event-unread and keeps the remembered row in step', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.resolve({ unread: true }));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 1 + 2, ACTION: 2 });
  assert.deepEqual(s.api.calls, [['post', '/api/smartwatch/event-unread', { id: 'e3', ts: '2026-03-03T00:00:00Z' }]]);
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'Marked unread', TOAST_UNDO: 0, DETAIL_FLAGS: 1 | 2 | (80 << 8) }]);
  assert.equal(s.app.listRows(1)[3].unread, true);
});

test('REQ_ACTION refused by the server (409) sends its message as a toast without undo', async () => {
  const err = Object.assign(new Error('That event changed: reopen it'), { status: 409, code: 'http' });
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] }, () => Promise.reject(err));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 1 });
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'That event changed: reopen it', TOAST_UNDO: 0 }]);
  assert.equal(s.app.listRows(1)[0].unread, true);
});

test('REQ_ACTION that cannot reach the server answers an error, not a toast', async () => {
  const err = Object.assign(new Error('timeout'), { status: 0, code: 'unreachable' });
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] }, () => Promise.reject(err));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 1 });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].ERR_CODE, 1);
});

test('REQ_ACTION on a Slack row, a row that cannot be marked or an unknown row posts nothing', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] });
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 1, ACTION: 1 });
  await s.app.handle({ REQ: 4, REQ_ID: 4, LIST: 1, INDEX: 2, ACTION: 1 });
  await s.app.handle({ REQ: 4, REQ_ID: 5, LIST: 1, INDEX: 9, ACTION: 1 });
  assert.deepEqual(s.api.calls, []);
  assert.deepEqual(s.sent.map((d) => d.ERR_CODE), [3, 3, 3]);
});

test('a mark is not answered again after a settings save', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.reject(Object.assign(new Error('logged out'), { status: 401, code: 'logged_out' })));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 1 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  await s.app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble');
  assert.deepEqual(s.api.calls.filter((c) => c[0] !== 'login'), []);
  assert.deepEqual(s.sent, []);
});

// ---------- undo ----------

async function markOnce(s, index, id) {
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: index, ACTION: 1 });
  s.sent.length = 0;
  s.api.calls.length = 0;
}

// Previews the remembered undo (REQ_UNDO_PREVIEW), as the watch's undo
// confirmation does before its check sends REQ_UNDO.
async function previewUndo(s) {
  if (!s.api.undoPreviewWrapped) {
    const get = s.api.get;
    s.api.get = (path, query) => (path === '/api/smartwatch/undo/preview'
      ? Promise.resolve({ question: 'q', total: 1, rows: [], more: 0 })
      : get(path, query));
    s.api.undoPreviewWrapped = true;
  }
  await s.app.handle({ REQ: 9, REQ_ID: 90 });
  s.sent.length = 0;
  s.api.calls.length = 0;
}

function undoSetup(post) {
  return detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] }, post);
}

function markPost(ids) {
  return (path) => path === '/api/smartwatch/undo'
    ? Promise.resolve({ undone: true })
    : Promise.resolve({ unread: false, undo: { id: ids.shift(), summary: 'Marked read', expires_in: 10 } });
}

test('REQ_UNDO posts the remembered undo id and toasts "Undone"', async () => {
  const s = undoSetup(markPost(['u1']));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.deepEqual(s.api.calls, [['post', '/api/smartwatch/undo', { id: 'u1' }]]);
  assert.deepEqual(s.sent, [{ REQ_ID: 4, TOAST_TEXT: 'Undone', TOAST_UNDO: 0 }]);
});

test('REQ_UNDO with no preview on record toasts the way to confirm it and posts nothing', async () => {
  const s = undoSetup(markPost(['u1']));
  await openActivity(s);
  await markOnce(s, 0);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.deepEqual(s.api.calls, []);
  assert.deepEqual(s.sent, [{ REQ_ID: 4, TOAST_TEXT: 'Open Undo from the menu to confirm it', TOAST_UNDO: 0 }]);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 5 });
  assert.equal(s.sent[0].TOAST_TEXT, 'Undone');
});

test('REQ_UNDO uses the undo once: a second one has nothing to undo', async () => {
  const s = undoSetup(markPost(['u1']));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  await s.app.handle({ REQ: 7, REQ_ID: 5 });
  assert.deepEqual(s.api.calls, []);
  assert.deepEqual(s.sent, [{ REQ_ID: 5, TOAST_TEXT: 'Nothing to undo', TOAST_UNDO: 0 }]);
});

test('a new mark replaces the remembered undo', async () => {
  const s = undoSetup(markPost(['u1', 'u2']));
  await openActivity(s);
  await markOnce(s, 0);
  await markOnce(s, 3);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.deepEqual(s.api.calls, [['post', '/api/smartwatch/undo', { id: 'u2' }]]);
});

test('REQ_UNDO with nothing remembered toasts "Nothing to undo" and posts nothing', async () => {
  const s = undoSetup();
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.deepEqual(s.api.calls, []);
  assert.deepEqual(s.sent, [{ REQ_ID: 4, TOAST_TEXT: 'Nothing to undo', TOAST_UNDO: 0 }]);
});

test('REQ_UNDO answered 409 toasts "Couldn\'t undo: it changed since"', async () => {
  const conflict = Object.assign(new Error('it changed since, so it was left alone'), { status: 409, code: 'http' });
  const s = undoSetup((path) => path === '/api/smartwatch/undo' ? Promise.reject(conflict) : markPost(['u1'])(path));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.deepEqual(s.sent, [{ REQ_ID: 4, TOAST_TEXT: "Couldn't undo: it changed since", TOAST_UNDO: 0 }]);
});

test('REQ_UNDO of a multi-entry undo answered 409 toasts the server\'s message with the count', async () => {
  const msg = '2 of 5 could not be undone: they changed since, so they were left alone; the rest were undone';
  const conflict = Object.assign(new Error(msg), { status: 409, code: 'http' });
  const s = undoSetup((path) => path === '/api/smartwatch/undo' ? Promise.reject(conflict) : markPost(['u1'])(path));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.equal(s.sent[0].TOAST_TEXT, msg);
});

test('REQ_UNDO answered 410 toasts "Too late to undo"', async () => {
  const gone = Object.assign(new Error('this can no longer be undone'), { status: 410, code: 'http' });
  const s = undoSetup((path) => path === '/api/smartwatch/undo' ? Promise.reject(gone) : markPost(['u1'])(path));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.deepEqual(s.sent, [{ REQ_ID: 4, TOAST_TEXT: 'Too late to undo', TOAST_UNDO: 0 }]);
});

test('REQ_UNDO that cannot reach the server answers an error and keeps the undo', async () => {
  const down = Object.assign(new Error('timeout'), { status: 0, code: 'unreachable' });
  let fail = true;
  const s = undoSetup((path) => path === '/api/smartwatch/undo'
    ? (fail ? Promise.reject(down) : Promise.resolve({ undone: true })) : markPost(['u1'])(path));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.equal(s.sent[0].ERR_CODE, 1);
  fail = false;
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 5 });
  assert.equal(s.sent[0].TOAST_TEXT, 'Undone');
});

test('a mark answered without an undo forgets the remembered one', async () => {
  const s = undoSetup((path, body) => body.id === 'e0'
    ? Promise.resolve({ unread: false, undo: { id: 'u1', summary: 'x', expires_in: 10 } })
    : Promise.resolve({ unread: false }));
  await openActivity(s);
  await markOnce(s, 0);
  await markOnce(s, 3);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  assert.equal(s.sent[0].TOAST_TEXT, 'Nothing to undo');
});

test('REQ_UNDO is not answered again after a settings save', async () => {
  const s = undoSetup(markPost(['u1']));
  await openActivity(s);
  await markOnce(s, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 4 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  await s.app.saveSettings({ host: 'mac.local', port: '8476', password: '' }, 'Pebble');
  assert.deepEqual(s.api.calls, []);
  assert.deepEqual(s.sent, []);
});

// ---------- mark all read ----------

const PREVIEW = '/api/smartwatch/mark-all/preview';
const MARK_ALL = '/api/smartwatch/mark-all';

function preview(over) {
  return Object.assign({ api_version: 1, token: 'tok1', total: 3, summary: '2 GitHub · 1 Jira',
    rows: rows(3), more: 0, kept: 0, slack_kept: 0 }, over || {});
}

// pages as listSetup's; posts answers each POST path from a queue (or a function of the body).
function markAllSetup(pages, posts) {
  return detailSetup(pages, (path, body) => {
    const a = posts[path];
    const v = typeof a === 'function' ? a(body) : (a && a.length ? a.shift() : {});
    return v && v.reject ? Promise.reject(v.reject) : Promise.resolve(v);
  });
}

function posted(s, path) {
  return s.api.calls.filter((c) => c[0] === 'post' && c[1] === path).map((c) => c[2]);
}

test('REQ_PREVIEW from a filtered activity list sends its filters, unread only implied', async () => {
  const s = markAllSetup({ '/api/smartwatch/home': [HOME] }, { [PREVIEW]: [preview()] });
  await s.app.handle({ REQ: 1, REQ_ID: 1 });
  await s.app.handle({ REQ: 5, REQ_ID: 2, LIST: 1, INDEX: -1, FILTERS: 3, TYPES: 2 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'activity', humans_only: true, types: ['pr.ci'] }]);
});

test('REQ_PREVIEW from a resource\'s activity scopes to that resource, with the filters', async () => {
  const res = [{ id: 'pr:o/r#1', title: 'PR', sub: '', ts: 1, unread: true, kind: 'P' }];
  const s = markAllSetup({
    '/api/smartwatch/resources': [{ rows: res, next: '' }],
    '/api/smartwatch/activity': [{ rows: rows(1), next: '' }],
  }, { [PREVIEW]: [preview()] });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 3, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await s.app.handle({ REQ: 2, REQ_ID: 2, LIST: 4, FILTERS: 2, TYPES: 0, PAGE: 0, INDEX: 0 });
  await s.app.handle({ REQ: 5, REQ_ID: 3, LIST: 4, INDEX: -1, FILTERS: 3, TYPES: 0 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'resource', type: 'pr', id: 'o/r#1', humans_only: true }]);
});

test('REQ_PREVIEW from home is everything, whatever the filters; tasks list is the listed tasks', async () => {
  const s = markAllSetup({ '/api/smartwatch/tasks': [{ rows: rows(1), next: '' }] },
    { [PREVIEW]: [preview(), preview()] });
  await s.app.handle({ REQ: 2, REQ_ID: 9, LIST: 2, PAGE: 0, TASK_VIEW: 3 });
  await s.app.handle({ REQ: 5, REQ_ID: 1, LIST: 0, INDEX: -1, FILTERS: 3, TYPES: 1 });
  await s.app.handle({ REQ: 5, REQ_ID: 2, LIST: 2, INDEX: -1, FILTERS: 3, TYPES: 1 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'all' }, { kind: 'tasks', view: {
    pin_in_progress: true, pin_starred: true, show_completed: false, include_archived: false, sort: 'priority' } }]);
  assert.ok(s.api.calls.every((c) => c[1] !== '/api/smartwatch/home'));
});

test('REQ_PREVIEW from an event\'s detail is its resource, unfiltered; from a task\'s, the task', async () => {
  const s = markAllSetup({
    '/api/smartwatch/activity': [{ rows: markRows(), next: '' }],
    '/api/smartwatch/event': [{ id: 'e3', title: 'x', kind: 'P', resource: { type: 'jira', id: 'PROJ-1', title: 'P' } }],
    '/api/smartwatch/task': [{ kind: 'T', title: 'T7' }],
  }, { [PREVIEW]: [preview(), preview()] });
  await openActivity(s);
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 1, INDEX: 3 });
  await s.app.handle({ REQ: 5, REQ_ID: 3, LIST: 1, INDEX: 3, FILTERS: 2, TYPES: 0 });
  await s.app.handle({ REQ: 5, REQ_ID: 4, LIST: 1, INDEX: 2, FILTERS: 2, TYPES: 0 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'resource', type: 'jira', id: 'PROJ-1' }, { kind: 'task', task_id: 7 }]);
});

test('REQ_PREVIEW from an event whose detail was never fetched reads the event for its resource', async () => {
  const s = markAllSetup({
    '/api/smartwatch/activity': [{ rows: markRows(), next: '' }],
    '/api/smartwatch/event': [{ id: 'e0', kind: 'P', resource: { type: 'pr', id: 'o/r#2' } }],
  }, { [PREVIEW]: [preview()] });
  await openActivity(s);
  await s.app.handle({ REQ: 5, REQ_ID: 3, LIST: 1, INDEX: 0, FILTERS: 0, TYPES: 0 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'resource', type: 'pr', id: 'o/r#2' }]);
});

test('REQ_PREVIEW of a task row on the Tasks list is that task; of a Resources row, its resource', async () => {
  const s = markAllSetup({
    '/api/smartwatch/tasks': [{ rows: [{ id: '12', title: 'T12', sub: '', ts: 1, unread: true, kind: 'T' }], next: '' }],
    '/api/smartwatch/resources': [{ rows: [{ id: 'slack:C1:123.4', title: 'Th', sub: '', ts: 1, unread: true, kind: 'S' }], next: '' }],
  }, { [PREVIEW]: [preview(), preview()] });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await s.app.handle({ REQ: 2, REQ_ID: 2, LIST: 3, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await s.app.handle({ REQ: 5, REQ_ID: 3, LIST: 2, INDEX: 0, FILTERS: 0, TYPES: 0 });
  await s.app.handle({ REQ: 5, REQ_ID: 4, LIST: 3, INDEX: 0, FILTERS: 0, TYPES: 0 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'task', task_id: 12 }, { kind: 'resource', type: 'slack', id: 'C1:123.4' }]);
});

test('REQ_PREVIEW for a row that is not remembered answers an error and posts nothing', async () => {
  const s = markAllSetup({}, {});
  await s.app.handle({ REQ: 5, REQ_ID: 3, LIST: 1, INDEX: 4, FILTERS: 0, TYPES: 0 });
  await s.app.handle({ REQ: 5, REQ_ID: 4, LIST: 4, INDEX: -1, FILTERS: 0, TYPES: 0 });
  assert.deepEqual(s.api.calls, []);
  assert.deepEqual(s.sent.map((d) => d.ERR_CODE), [3, 3]);
});

test('REQ_PREVIEW with nothing to mark toasts "Nothing unread here" and sends no confirmation', async () => {
  const s = markAllSetup({}, { [PREVIEW]: [preview({ token: '', total: 0, rows: [], summary: '' })] });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  assert.deepEqual(s.sent, [{ REQ_ID: 7, TOAST_TEXT: 'Nothing unread here', TOAST_UNDO: 0 }]);
});

test('REQ_PREVIEW sends the confirmation, then its rows under LIST_CONFIRM, then the end', async () => {
  const s = markAllSetup({}, { [PREVIEW]: [preview({ total: 30, more: 27, kept: 5, slack_kept: 2 })] });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  assert.deepEqual(s.sent[0], { REQ_ID: 7, CONFIRM_TOTAL: 30, CONFIRM_SUMMARY: '2 GitHub · 1 Jira',
    CONFIRM_MORE: 27, CONFIRM_KEPT: 5, CONFIRM_SLACK: 2 });
  assert.deepEqual(s.sent.slice(1, 4).map((d) => [d.REQ_ID, d.ROW_INDEX, d.ROW_TITLE]),
    [[7, 0, 'T0'], [7, 1, 'T1'], [7, 2, 'T2']]);
  assert.deepEqual(s.sent[4], { REQ_ID: 7, END_COUNT: 3, END_MORE: 1 });
  assert.equal(s.sent.length, 5);
  assert.deepEqual(s.app.listRows(5).map((r) => r.id), ['e0', 'e1', 'e2']);
});

test('REQ_CONFIRM posts the kept token and toasts "Marked N read" with undo, replacing the undo', async () => {
  const s = markAllSetup({}, {
    [PREVIEW]: [preview({ token: 'tokA', total: 7 })],
    [MARK_ALL]: [{ marked: 7, summary: 'x', undo: { id: 'u9', expires_in: 10 } }],
    '/api/smartwatch/undo': [{ undone: true }],
  });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  assert.deepEqual(posted(s, MARK_ALL), [{ token: 'tokA' }]);
  assert.deepEqual(s.sent, [{ REQ_ID: 8, TOAST_TEXT: 'Marked 7 read', TOAST_UNDO: 1, UNDO_ACTION: 'Marked 7 read', CONFIRM_TOTAL: 7 }]);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 9 });
  assert.deepEqual(posted(s, '/api/smartwatch/undo'), [{ id: 'u9' }]);
});

test('REQ_CONFIRM uses the token once: a second confirm has nothing to confirm', async () => {
  const s = markAllSetup({}, { [PREVIEW]: [preview()], [MARK_ALL]: [{ marked: 3, undo: { id: 'u1' } }] });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 6, REQ_ID: 9 });
  assert.equal(posted(s, MARK_ALL).length, 1);
  assert.deepEqual(s.sent, [{ REQ_ID: 9, TOAST_TEXT: 'That preview expired', TOAST_UNDO: 0 }]);
});

test('REQ_CONFIRM answered with an error says how many were marked and that some failed', async () => {
  const s = markAllSetup({}, {
    [PREVIEW]: [preview()], [MARK_ALL]: [{ marked: 2, error: 'db locked', undo: { id: 'u1' } }],
  });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  assert.deepEqual(s.sent, [{ REQ_ID: 8, TOAST_TEXT: '2 marked; some failed', TOAST_UNDO: 1, UNDO_ACTION: '2 marked; some failed', CONFIRM_TOTAL: 2 }]);
});

test('REQ_CONFIRM answered 410 toasts "That preview expired"', async () => {
  const gone = Object.assign(new Error('preview expired'), { status: 410, code: 'http' });
  const s = markAllSetup({}, { [PREVIEW]: [preview()], [MARK_ALL]: [{ reject: gone }] });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  assert.deepEqual(s.sent, [{ REQ_ID: 8, TOAST_TEXT: 'That preview expired', TOAST_UNDO: 0 }]);
});

test('REQ_CONFIRM that cannot reach the server answers an error and keeps the token', async () => {
  const down = Object.assign(new Error('timeout'), { status: 0, code: 'unreachable' });
  const s = markAllSetup({}, { [PREVIEW]: [preview({ token: 'tokB' })], [MARK_ALL]: [{ reject: down }, { marked: 3 }] });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  assert.equal(s.sent[0].ERR_CODE, 1);
  await s.app.handle({ REQ: 6, REQ_ID: 9 });
  assert.deepEqual(posted(s, MARK_ALL), [{ token: 'tokB' }, { token: 'tokB' }]);
  assert.equal(s.sent[1].TOAST_TEXT, 'Marked 3 read');
});

test('REQ_CONFIRM is not answered again after a settings save', async () => {
  const s = markAllSetup({}, { [PREVIEW]: [preview()],
    [MARK_ALL]: [{ reject: Object.assign(new Error('logged out'), { status: 401, code: 'logged_out' }) }] });
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  await s.app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble');
  assert.deepEqual(s.api.calls.filter((c) => c[0] !== 'login'), []);
  assert.deepEqual(s.sent, []);
});

test('an older preview answering after a newer one sends nothing and keeps the newer token', async () => {
  let release;
  const late = new Promise((r) => { release = r; });
  const answers = [() => late, () => Promise.resolve(preview({ token: 'new' }))];
  const s = markAllSetup({}, { [PREVIEW]: () => answers.shift()(), [MARK_ALL]: [{ marked: 3 }] });
  const first = s.app.handle({ REQ: 5, REQ_ID: 1, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  await s.app.handle({ REQ: 5, REQ_ID: 2, LIST: 1, INDEX: -1, FILTERS: 0, TYPES: 0 });
  release(preview({ token: 'old' }));
  await first;
  assert.ok(s.sent.every((d) => d.REQ_ID === 2));
  await s.app.handle({ REQ: 6, REQ_ID: 3 });
  assert.deepEqual(posted(s, MARK_ALL), [{ token: 'new' }]);
});

// ---------- REQ_UNDO_PREVIEW ----------

const UNDO_PREVIEW = '/api/smartwatch/undo/preview';

// A mark all read (its undo {id:'u9', action}) ready to be previewed; the
// preview GET answers from `undoPreviewAnswer`.
async function markedAll(undoPreviewAnswer, extraPosts, pages) {
  const gets = { [UNDO_PREVIEW]: undoPreviewAnswer };
  const s = markAllSetup(pages || {}, Object.assign({
    [PREVIEW]: [preview({ token: 'tokA', total: 3 })],
    [MARK_ALL]: [{ marked: 3, undo: { id: 'u9', action: 'Mark 3 unread again' } }],
    '/api/smartwatch/undo': [{ undone: true }],
  }, extraPosts || {}));
  const get = s.api.get;
  s.api.get = (path, query) => (path === UNDO_PREVIEW
    ? (s.api.calls.push(['get', path, query]), undoPreviewAnswer())
    : get(path, query));
  await s.app.handle({ REQ: 5, REQ_ID: 7, LIST: 0, INDEX: -1, FILTERS: 0, TYPES: 0 });
  await s.app.handle({ REQ: 6, REQ_ID: 8 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  return s;
}

test('REQ_UNDO_PREVIEW with nothing remembered toasts "Nothing to undo"', async () => {
  const s = markAllSetup({}, {});
  await s.app.handle({ REQ: 9, REQ_ID: 3 });
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'Nothing to undo', TOAST_UNDO: 0 }]);
});

test('REQ_UNDO_PREVIEW gets the preview for the remembered undo and answers confirm, rows, end', async () => {
  const s = await markedAll(() => Promise.resolve({ api_version: 1, question: 'Mark these 3 unread again?', total: 3, rows: rows(3), more: 0 }));
  await s.app.handle({ REQ: 9, REQ_ID: 10 });
  assert.deepEqual(s.api.calls, [['get', UNDO_PREVIEW, { id: 'u9' }]]);
  assert.deepEqual(s.sent[0], { REQ_ID: 10, CONFIRM_TOTAL: 3, CONFIRM_SUMMARY: '', CONFIRM_MORE: 0,
    CONFIRM_KEPT: 0, CONFIRM_SLACK: 0, CONFIRM_TITLE: 'Mark these 3 unread again?' });
  assert.deepEqual(s.sent.slice(1, 4).map((d) => [d.REQ_ID, d.ROW_INDEX, d.ROW_TITLE]),
    [[10, 0, 'T0'], [10, 1, 'T1'], [10, 2, 'T2']]);
  assert.deepEqual(s.sent[4], { REQ_ID: 10, END_COUNT: 3, END_MORE: 0 });
  assert.equal(s.sent.length, 5);
  assert.deepEqual(s.app.listRows(5).map((r) => r.id), ['e0', 'e1', 'e2']);
});

test('REQ_UNDO_PREVIEW answered 410 toasts "Too late to undo" and forgets the undo', async () => {
  const gone = Object.assign(new Error('this can no longer be undone'), { status: 410, code: 'http' });
  const s = await markedAll(() => Promise.reject(gone));
  await s.app.handle({ REQ: 9, REQ_ID: 10 });
  assert.deepEqual(s.sent, [{ REQ_ID: 10, TOAST_TEXT: 'Too late to undo', TOAST_UNDO: 0 }]);
  await s.app.handle({ REQ: 7, REQ_ID: 11 });
  assert.equal(s.sent[1].TOAST_TEXT, 'Nothing to undo');
});

test('REQ_UNDO_PREVIEW that cannot reach the server answers an error and keeps the undo', async () => {
  const down = Object.assign(new Error('timeout'), { status: 0, code: 'unreachable' });
  let fail = true;
  const s = await markedAll(() => (fail ? Promise.reject(down)
    : Promise.resolve({ question: 'q', total: 3, rows: rows(3), more: 0 })));
  await s.app.handle({ REQ: 9, REQ_ID: 10 });
  assert.equal(s.sent[0].ERR_CODE, 1);
  fail = false;
  await s.app.handle({ REQ: 9, REQ_ID: 11 });
  await s.app.handle({ REQ: 7, REQ_ID: 12 });
  assert.deepEqual(posted(s, '/api/smartwatch/undo'), [{ id: 'u9' }]);
});

test('REQ_UNDO after a preview posts the previewed id', async () => {
  const s = await markedAll(() => Promise.resolve({ question: 'q', total: 3, rows: rows(3), more: 0 }));
  await s.app.handle({ REQ: 9, REQ_ID: 10 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 7, REQ_ID: 11 });
  assert.deepEqual(posted(s, '/api/smartwatch/undo'), [{ id: 'u9' }]);
  assert.deepEqual(s.sent, [{ REQ_ID: 11, TOAST_TEXT: 'Undone', TOAST_UNDO: 0 }]);
});

test('REQ_UNDO after a newer mark replaced the previewed undo toasts "That undo was replaced"', async () => {
  const s = await markedAll(() => Promise.resolve({ question: 'q', total: 3, rows: rows(3), more: 0 }),
    { '/api/smartwatch/event-read': [{ unread: false, undo: { id: 'u10', action: 'Mark unread again' } }] },
    { '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] });
  await s.app.handle({ REQ: 9, REQ_ID: 10 });
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 12, LIST: 1, INDEX: 0, ACTION: 1 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  await s.app.handle({ REQ: 7, REQ_ID: 13 });
  assert.deepEqual(posted(s, '/api/smartwatch/undo'), []);
  assert.deepEqual(s.sent, [{ REQ_ID: 13, TOAST_TEXT: 'That undo was replaced', TOAST_UNDO: 0 }]);
});

// ---------- ACT_OPEN_DESKTOP, ACT_CMUX and REQ_LOGOUT ----------

const OPEN = '/api/smartwatch/open-desktop';
const CMUX = '/api/smartwatch/cmux-switch';

test('ACT_OPEN_DESKTOP on an event row posts {kind:"event", id} and toasts "Opened on desktop"', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.resolve({ opened: true, url: 'http://127.0.0.1:8475/x' }));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 3, ACTION: 3 });
  assert.deepEqual(s.api.calls, [['post', OPEN, { kind: 'event', id: 'e3' }]]);
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'Opened on desktop', TOAST_UNDO: 0 }]);
});

test('ACT_OPEN_DESKTOP on an activity row with a task_id posts the task, id as a string', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] });
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 2, ACTION: 3 });
  assert.deepEqual(s.api.calls, [['post', OPEN, { kind: 'task', id: '7' }]]);
});

test('ACT_OPEN_DESKTOP on a Slack event row is allowed (only marking is not)', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] });
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 1, ACTION: 3 });
  assert.deepEqual(s.api.calls, [['post', OPEN, { kind: 'event', id: 'e1' }]]);
});

test('ACT_OPEN_DESKTOP on a task row posts the task; on a resource row, the raw resource id', async () => {
  const s = detailSetup({
    '/api/smartwatch/tasks': [{ rows: [{ id: 12, title: 'T12 x', sub: '', ts: 1, unread: false, kind: 'T' }], next: '' }],
    '/api/smartwatch/resources': [{ rows: [{ id: 'slack:C1:123.4', title: 'thread', sub: '', ts: 1, unread: false, kind: 'S' }], next: '' }],
  });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await s.app.handle({ REQ: 2, REQ_ID: 2, LIST: 3, FILTERS: 0, TYPES: 0, PAGE: 0 });
  s.api.calls.length = 0;
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 2, INDEX: 0, ACTION: 3 });
  await s.app.handle({ REQ: 4, REQ_ID: 4, LIST: 3, INDEX: 0, ACTION: 3 });
  assert.deepEqual(s.api.calls, [
    ['post', OPEN, { kind: 'task', id: '12' }],
    ['post', OPEN, { kind: 'resource', id: 'slack:C1:123.4' }],
  ]);
});

test('ACT_OPEN_DESKTOP with INDEX -1 in a resource\'s activity list opens the resource itself', async () => {
  const res = [{ id: 'pr:o/r#1', title: 'PR', sub: '', ts: 1, unread: true, kind: 'P' }];
  const s = detailSetup({
    '/api/smartwatch/resources': [{ rows: res, next: '' }],
    '/api/smartwatch/activity': [{ rows: rows(1), next: '' }],
  });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 3, FILTERS: 0, TYPES: 0, PAGE: 0 });
  await s.app.handle({ REQ: 2, REQ_ID: 2, LIST: 4, FILTERS: 0, TYPES: 0, PAGE: 0, INDEX: 0 });
  s.api.calls.length = 0;
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 4, INDEX: -1, ACTION: 4 });
  assert.deepEqual(s.api.calls, [['post', CMUX, { kind: 'resource', id: 'pr:o/r#1' }]]);
});

test('ACT_CMUX toasts "Switched to <workspace>"', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.resolve({ workspace: 'feature-x' }));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 4 });
  assert.deepEqual(s.api.calls, [['post', CMUX, { kind: 'event', id: 'e0' }]]);
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'Switched to feature-x', TOAST_UNDO: 0 }]);
});

test('a cmux 409 toasts the server\'s message', async () => {
  const no = Object.assign(new Error('cmux is not available'), { status: 409, code: 'http' });
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.reject(no));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 4 });
  assert.deepEqual(s.sent, [{ REQ_ID: 3, TOAST_TEXT: 'cmux is not available', TOAST_UNDO: 0 }]);
});

test('an unreachable server answers an error for open on desktop', async () => {
  const down = Object.assign(new Error('timeout'), { status: 0, code: 'unreachable' });
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.reject(down));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 3 });
  assert.equal(s.sent[0].ERR_CODE, 1);
});

test('an open or switch is not undoable and leaves the pending undo alone', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    (path) => Promise.resolve(path === OPEN ? { opened: true } : { unread: false, undo: { id: 'u1' } }));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 1 });
  await s.app.handle({ REQ: 4, REQ_ID: 4, LIST: 1, INDEX: 3, ACTION: 3 });
  assert.equal(s.sent[s.sent.length - 1].TOAST_UNDO, 0);
  await previewUndo(s);
  await s.app.handle({ REQ: 7, REQ_ID: 5 });
  assert.deepEqual(s.api.calls, [['post', '/api/smartwatch/undo', { id: 'u1' }]]);
});

test('ACT_OPEN_DESKTOP for a row that is not remembered answers an error and posts nothing', async () => {
  const s = detailSetup({});
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 3, ACTION: 3 });
  assert.deepEqual(s.api.calls, []);
  assert.equal(s.sent[0].ERR_CODE, 3);
});

test('ACT_OPEN_DESKTOP is not answered again after a settings save', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.reject(Object.assign(new Error('logged out'), { status: 401, code: 'logged_out' })));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 3 });
  s.sent.length = 0;
  s.api.calls.length = 0;
  await s.app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble');
  assert.deepEqual(s.api.calls.filter((c) => c[0] !== 'login'), []);
});

test('REQ_LOGOUT forgets the token and answers ERR_NOT_CONFIGURED', async () => {
  const { api, sent, app } = setup({ get: HOME });
  await app.handle({ REQ: 8, REQ_ID: 6 });
  assert.equal(api.hasToken(), false);
  assert.deepEqual(api.calls, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].REQ_ID, 6);
  assert.equal(sent[0].ERR_CODE, 4);
});

test('REQ_LOGOUT with no token is the same answer', async () => {
  const { api, sent, app } = setup({ token: false });
  await app.handle({ REQ: 8, REQ_ID: 6 });
  assert.equal(api.hasToken(), false);
  assert.equal(sent[0].ERR_CODE, 4);
});

test('after a logout, saving settings with a password loads Home again, under the logout\'s REQ_ID', async () => {
  const { api, sent, app } = setup({ get: HOME });
  await app.handle({ REQ: 8, REQ_ID: 6 });
  sent.length = 0;
  await app.saveSettings({ host: 'mac.local', port: '8476', password: 'pw' }, 'Pebble');
  assert.equal(api.hasToken(), true);
  assert.deepEqual(api.calls.filter((c) => c[0] === 'get').map((c) => c[1]), ['/api/smartwatch/home']);
  assert.ok(sent.length > 0 && sent.every((d) => d.REQ_ID === 6));
  assert.equal(sent[0].HOME_ACT_UNREAD, 12);
});

test('a logout forgets what was remembered: no row, undo or preview survives', async () => {
  const s = detailSetup({ '/api/smartwatch/activity': [{ rows: markRows(), next: '' }] },
    () => Promise.resolve({ unread: false, undo: { id: 'u1' } }));
  await openActivity(s);
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 1, INDEX: 0, ACTION: 1 });
  await s.app.handle({ REQ: 8, REQ_ID: 4 });
  s.api.hasToken = () => true;
  s.api.calls.length = 0;
  await s.app.handle({ REQ: 7, REQ_ID: 5 });
  assert.deepEqual(s.api.calls, []);
  assert.equal(s.sent[s.sent.length - 1].TOAST_TEXT, 'Nothing to undo');
});

// ---------- task view, headings, task activity, subtasks ----------

const TASK_ROWS = [
  { kind: 'H', title: 'In progress' },
  { id: 7, kind: 'T', title: 'T7 a', sub: 'open', state: 'in_progress' },
];

function taskSetup(extra) {
  return markAllSetup(Object.assign({
    '/api/smartwatch/tasks': [{ rows: TASK_ROWS, next: '' }],
  }, extra || {}), { [PREVIEW]: [preview()] });
}

test('the Tasks list sends the view from TASK_VIEW as query parameters', async () => {
  const s = taskSetup();
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, PAGE: 0, TASK_VIEW: 2 | (2 << 8) });
  assert.deepEqual(s.api.calls[0], ['get', '/api/smartwatch/tasks', {
    pin_in_progress: '0', pin_starred: '1', show_completed: '0', include_archived: '0', sort: 'due' }]);
  assert.equal(s.sent[0].ROW_FLAGS >> 8 & 0xff, 72);
  assert.equal(s.sent[0].ROW_FLAGS & 0xff, 0);
});

test('detail and action on a heading row answer the gone error and send no request', async () => {
  const s = taskSetup();
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, PAGE: 0 });
  const before = s.api.calls.length;
  s.sent.length = 0;
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 2, INDEX: 0 });
  await s.app.handle({ REQ: 4, REQ_ID: 3, LIST: 2, INDEX: 0, ACTION: 3 });
  await s.app.handle({ REQ: 5, REQ_ID: 4, LIST: 2, INDEX: 0 });
  assert.equal(s.sent.length, 3);
  assert.ok(s.sent.every((d) => d.ERR_CODE === 3 && /gone/.test(d.ERR_TEXT)));
  assert.equal(s.api.calls.length, before);
});

test('detail on the row after a heading reads that task, with subtask lines', async () => {
  const s = taskSetup({ '/api/smartwatch/task': [{ kind: 'T', title: 'T7 a', sub: 'open', description: 'D',
    subtasks_done: 1, subtasks_total: 6,
    subtasks: [{ text: 'a', checked: true }, { text: 'b', checked: false }], subtasks_more: 3, links: ['L'] }] });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, PAGE: 0 });
  s.sent.length = 0;
  await s.app.handle({ REQ: 3, REQ_ID: 2, LIST: 2, INDEX: 1 });
  assert.deepEqual(s.api.calls.pop(), ['get', '/api/smartwatch/task', { id: '7' }]);
  assert.equal(s.sent[0].DETAIL_BODY, 'D\n\nSubtasks 1/6\n\n[x] a\n[ ] b\n\u2026 and 3 more\n\nL');
});

test('LIST_TASK_ACTIVITY reads /activity with task_id and the filters, and marks its task activity', async () => {
  const s = taskSetup({ '/api/smartwatch/activity': [{ rows: rows(2), next: '' }] });
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, PAGE: 0 });
  await s.app.handle({ REQ: 2, REQ_ID: 2, LIST: 6, INDEX: 1, PAGE: 0, FILTERS: 3, TYPES: 0 });
  assert.deepEqual(s.api.calls.pop(), ['get', '/api/smartwatch/activity',
    { unread_only: '1', humans_only: '1', limit: '20', task_id: '7' }]);
  await s.app.handle({ REQ: 5, REQ_ID: 3, LIST: 6, INDEX: -1, FILTERS: 3, TYPES: 0 });
  assert.deepEqual(posted(s, PREVIEW), [{ kind: 'task_activity', task_id: 7, humans_only: true }]);
});

test('LIST_TASK_ACTIVITY on a heading row answers the gone error without a request', async () => {
  const s = taskSetup();
  await s.app.handle({ REQ: 2, REQ_ID: 1, LIST: 2, PAGE: 0 });
  const before = s.api.calls.length;
  s.sent.length = 0;
  await s.app.handle({ REQ: 2, REQ_ID: 2, LIST: 6, INDEX: 0, PAGE: 0 });
  assert.equal(s.sent[0].ERR_CODE, 3);
  assert.equal(s.api.calls.length, before);
});
