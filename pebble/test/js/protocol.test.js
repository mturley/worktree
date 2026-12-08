const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const p = require('../../src/pkjs/protocol');
const { byteLength } = require("../../src/pkjs/bytes");

test('rowDict packs flags and the kind letter', () => {
  const d = p.rowDict(7, 3, {
    kind: 'P', title: 'x', sub: 'y', ts: 5, unread: true, can_mark: true, cmux_switchable: false,
  });
  assert.deepEqual(d, {
    REQ_ID: 7, ROW_INDEX: 3, ROW_TITLE: 'x', ROW_SUB: 'y', ROW_TS: 5,
    ROW_FLAGS: 1 | 2 | (80 << 8),
  });
});

test('rowDict: task_id, cmux and a missing kind', () => {
  const d = p.rowDict(1, 0, { kind: 'T', task_id: 4, cmux_switchable: true, title: 't', sub: '', ts: 0 });
  assert.equal(d.ROW_FLAGS, 8 | 4 | ('T'.charCodeAt(0) << 8));
  assert.equal(p.rowDict(1, 0, { title: 't' }).ROW_FLAGS >> 8, '?'.charCodeAt(0));
});

test('rowDict caps strings by bytes', () => {
  const d = p.rowDict(1, 0, { kind: 'P', title: 'é'.repeat(200), sub: 'a'.repeat(300), ts: 1 });
  assert.ok(Buffer.byteLength(d.ROW_TITLE) <= 255);
  assert.ok(Buffer.byteLength(d.ROW_SUB) <= 160);
});

test('endDict', () => {
  assert.deepEqual(p.endDict(2, 20, true), { REQ_ID: 2, END_COUNT: 20, END_MORE: 1 });
  assert.deepEqual(p.endDict(2, 3, false), { REQ_ID: 2, END_COUNT: 3, END_MORE: 0 });
});

test('errorDict maps api error codes', () => {
  assert.deepEqual(p.errorDict(1, { code: 'logged_out', message: 'm' }),
    { REQ_ID: 1, ERR_CODE: 2, ERR_TEXT: 'm' });
  assert.equal(p.errorDict(1, { code: 'unreachable' }).ERR_CODE, 1);
  assert.equal(p.errorDict(1, { code: 'http', message: 'boom' }).ERR_CODE, 3);
  assert.equal(p.errorDict(1, { code: 'not_configured' }).ERR_CODE, 4);
  assert.equal(p.errorDict(1, { code: 'weird' }).ERR_CODE, 3);
  assert.equal(p.errorDict(1, new Error('x')).ERR_CODE, 3);
});

test('filterQuery turns bits back into the API query', () => {
  const keys = ['pr.comments', 'pr.reviews', 'pr.commits', 'pr.ci'];
  assert.deepEqual(p.filterQuery({ bits: 1, types: 0b1001 }, keys),
    { unread_only: '1', types: 'pr.comments,pr.ci' });
  assert.deepEqual(p.filterQuery({ bits: 2, types: 0 }, keys), { humans_only: '1' });
  assert.deepEqual(p.filterQuery({ bits: 0, types: 0 }, keys), {});
  assert.deepEqual(p.filterQuery({ bits: 3, types: 1 << 9 }, keys), { unread_only: '1', humans_only: '1' });
});

test('homeDicts: a counts dict, then one dict per type filter item', () => {
  const home = {
    activity: { unread: 4 },
    tasks: { open: 5, unread: 2 },
    resources: { count: 7, unread: 1 },
    cmux: true,
    type_filters: [
      { source: 'pr', label: 'GitHub', items: [{ key: 'pr.comments', label: 'Comments' }, { key: 'pr.ci', label: 'CI' }] },
      { source: 'jira', label: 'Jira', items: [{ key: 'jira.status', label: 'Status' }] },
    ],
  };
  const d = p.homeDicts(9, home);
  assert.equal(d.length, 4);
  assert.deepEqual(d[0], {
    REQ_ID: 9, HOME_ACT_UNREAD: 4, HOME_TASKS_OPEN: 5, HOME_TASKS_UNREAD: 2,
    HOME_RES_COUNT: 7, HOME_RES_UNREAD: 1, HOME_CMUX: 1,
  });
  assert.deepEqual(d.slice(1).map((x) => x.TF_INDEX), [0, 1, 2]);
  assert.deepEqual(d[2], { REQ_ID: 9, TF_INDEX: 1, TF_GROUP: 'GitHub', TF_LABEL: 'CI' });
  assert.equal(d[3].TF_GROUP, 'Jira');
  assert.equal(p.homeDicts(1, { activity: {}, tasks: {}, resources: {} }).length, 1);
});

test('detailDict, toastDict, confirmDict', () => {
  assert.deepEqual(
    p.detailDict(3, { kind: 'P', title: 'T', sub: 'S', body: 'B', unread: true, can_mark: true }),
    { REQ_ID: 3, DETAIL_TITLE: 'T', DETAIL_SUB: 'S', DETAIL_BODY: 'B', DETAIL_FLAGS: 1 | 2 | (80 << 8) });
  assert.ok(Buffer.byteLength(p.detailDict(3, { body: 'x'.repeat(5000) }).DETAIL_BODY) <= 2400);
  assert.deepEqual(p.toastDict(4, 'Undone', false), { REQ_ID: 4, TOAST_TEXT: 'Undone', TOAST_UNDO: 0 });
  assert.equal(p.toastDict(4, 'Marked', true).TOAST_UNDO, 1);
  assert.deepEqual(
    p.confirmDict(5, { total: 12, summary: 'Mark 12 read?', more: 3, kept: 2, slack_kept: 1 }),
    { REQ_ID: 5, CONFIRM_TOTAL: 12, CONFIRM_SUMMARY: 'Mark 12 read?', CONFIRM_MORE: 3, CONFIRM_KEPT: 2, CONFIRM_SLACK: 1 });
});

test('flagsOf packs task state and priority into bits 16-19 and leaves them zero otherwise', () => {
  const f = p.flagsOf({ kind: 'T', state: 'in_progress', priority: 'high' });
  assert.equal((f >> 16) & 3, 2);
  assert.equal((f >> 18) & 3, 3);
  assert.equal((p.flagsOf({ kind: 'T', state: 'done', priority: 'low' }) >> 16) & 15, 3 | (1 << 2));
  assert.equal((p.flagsOf({ kind: 'T', state: 'not_started', priority: 'medium' }) >> 16) & 15, 1 | (2 << 2));
  assert.equal(p.flagsOf({ kind: 'P', unread: true }) >> 16, 0);
  assert.equal(p.flagsOf({ kind: 'T' }) >> 16, 0);
  assert.equal(p.flagsOf({ kind: 'T', state: 'weird', priority: 'urgent' }) >> 16, 0);
});

test('toastDict carries the undo action text, falling back to the toast text', () => {
  assert.equal(p.toastDict(1, 'Marked 3 read', { id: 'u', action: 'Mark 3 unread again' }).UNDO_ACTION, 'Mark 3 unread again');
  assert.equal(p.toastDict(1, 'Marked read', { id: 'u' }).UNDO_ACTION, 'Marked read');
  assert.ok(!('UNDO_ACTION' in p.toastDict(1, 'Undone', null)));
});

test('confirmDict sets CONFIRM_TITLE only for a question', () => {
  assert.equal(p.confirmDict(1, { question: 'Mark these 3 unread again?', total: 3 }).CONFIRM_TITLE, 'Mark these 3 unread again?');
  assert.ok(!('CONFIRM_TITLE' in p.confirmDict(1, { total: 3 })));
});

test('protocol.js agrees with proto.h and package.json messageKeys', () => {
  const h = fs.readFileSync(path.join(__dirname, '../../src/c/proto.h'), 'utf8');
  const defs = {};
  for (const m of h.matchAll(/^\s*#define\s+([A-Z_0-9]+)\s+(\d+)/gm)) defs[m[1]] = Number(m[2]);
  for (const m of h.matchAll(/\b([A-Z][A-Z_0-9]+)\s*=\s*(\d+)/g)) defs[m[1]] = Number(m[2]);
  for (const [name, value] of Object.entries(p.consts)) {
    assert.equal(defs[name], value, name);
  }
  assert.ok(Object.keys(p.consts).length >= 20);
  const pkg = require('../../package.json');
  const used = new Set();
  const src = fs.readFileSync(path.join(__dirname, '../../src/pkjs/protocol.js'), 'utf8');
  for (const m of src.matchAll(/\b([A-Z][A-Z_]+[A-Z])\s*:/g)) used.add(m[1]);
  for (const k of used) {
    if (!(k in p.consts)) {
      assert.ok(pkg.pebble.messageKeys.includes(k), k);
    }
  }
});

test('the largest detail dict stays under the watch inbox (4096 bytes), by a conservative estimate', () => {
  const d = p.detailDict(1, { title: 'é'.repeat(300), sub: 'é'.repeat(300), body: 'é'.repeat(3000), kind: 'P' });
  let bytes = 1; // dictionary header
  Object.keys(d).forEach((k) => {
    bytes += 7 + (typeof d[k] === 'string' ? byteLength(d[k]) + 1 : 4);
  });
  assert.ok(byteLength(d.DETAIL_BODY) <= 2400 && byteLength(d.DETAIL_TITLE) <= 255 && byteLength(d.DETAIL_SUB) <= 160);
  assert.ok(bytes < 4096, 'estimated ' + bytes);
});

test('taskViewQuery decodes the TASK_VIEW bits; an unknown sort is priority', () => {
  assert.deepEqual(p.taskViewQuery(p.consts.TV_PIN_STARRED | (2 << p.consts.TV_SORT_SHIFT)),
    { pin_in_progress: '0', pin_starred: '1', show_completed: '0', include_archived: '0', sort: 'due' });
  assert.deepEqual(p.taskViewQuery(15 | (4 << 8)),
    { pin_in_progress: '1', pin_starred: '1', show_completed: '1', include_archived: '1', sort: 'custom' });
  assert.equal(p.taskViewQuery(7 << 8).sort, 'priority');
  assert.equal(p.taskViewQuery(0).sort, 'priority');
});

test('a heading row has the kind letter H and no other flags', () => {
  const f = p.flagsOf({ kind: 'H', title: 'Starred' });
  assert.equal((f >> 8) & 0xff, 72);
  assert.equal(f & 0xff, 0);
  assert.equal(f >> 16, 0);
});
