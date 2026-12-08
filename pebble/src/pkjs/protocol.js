// Builds the AppMessage dictionaries the phone sends the watch, and turns the
// watch's filter bits back into API queries. Keys are the names in
// package.json's messageKeys. The numeric constants mirror src/c/proto.h
// (protocol.test.js checks they agree).

var capBytes = require('./bytes').capBytes;

var C = {
  REQ_HOME: 1, REQ_LIST: 2, REQ_DETAIL: 3, REQ_ACTION: 4,
  REQ_PREVIEW: 5, REQ_CONFIRM: 6, REQ_UNDO: 7, REQ_LOGOUT: 8, REQ_UNDO_PREVIEW: 9,
  LIST_ACTIVITY: 1, LIST_TASKS: 2, LIST_RESOURCES: 3, LIST_RESOURCE_ACTIVITY: 4, LIST_CONFIRM: 5,
  LIST_TASK_ACTIVITY: 6,
  TV_PIN_IN_PROGRESS: 1, TV_PIN_STARRED: 2, TV_SHOW_COMPLETED: 4, TV_INCLUDE_ARCHIVED: 8,
  TV_SORT_SHIFT: 8,
  ACT_READ: 1, ACT_UNREAD: 2, ACT_OPEN_DESKTOP: 3, ACT_CMUX: 4,
  RF_UNREAD: 1, RF_CAN_MARK: 2, RF_CMUX: 4, RF_TASK: 8, RF_KIND_SHIFT: 8,
  RF_STATE_SHIFT: 16, RF_PRIO_SHIFT: 18,
  FB_UNREAD_ONLY: 1, FB_HUMANS_ONLY: 2,
  ERR_UNREACHABLE: 1, ERR_LOGGED_OUT: 2, ERR_HTTP: 3, ERR_NOT_CONFIGURED: 4
};

// The Tasks list's sorts, by the index in TASK_VIEW's bits 8-10.
var TASK_SORTS = ['priority', 'state', 'due', 'updated', 'custom'];

var TITLE_MAX = 255;
var SUB_MAX = 160;
var BODY_MAX = 2400;
var TEXT_MAX = 255;

var STATES = { not_started: 1, in_progress: 2, done: 3 };
var PRIORITIES = { low: 1, medium: 2, high: 3 };

function flagsOf(row) {
  if (row.kind === 'H') {
    // A heading row: its kind letter and nothing else.
    return 72 << C.RF_KIND_SHIFT;
  }
  var kind = row.kind ? String(row.kind).charCodeAt(0) : 63; // '?'
  var flags = 0;
  if (row.unread) flags |= C.RF_UNREAD;
  if (row.can_mark) flags |= C.RF_CAN_MARK;
  if (row.cmux_switchable) flags |= C.RF_CMUX;
  if (row.task_id) flags |= C.RF_TASK;
  var state = STATES[row.state] || 0;
  var prio = PRIORITIES[row.priority] || 0;
  return flags | ((kind & 0xff) << C.RF_KIND_SHIFT) |
    (state << C.RF_STATE_SHIFT) | (prio << C.RF_PRIO_SHIFT);
}

function rowDict(reqId, index, row) {
  return {
    REQ_ID: reqId,
    ROW_INDEX: index,
    ROW_TITLE: capBytes(row.title, TITLE_MAX),
    ROW_SUB: capBytes(row.sub, SUB_MAX),
    ROW_TS: row.ts || 0,
    ROW_FLAGS: flagsOf(row)
  };
}

function endDict(reqId, count, more) {
  return { REQ_ID: reqId, END_COUNT: count, END_MORE: more ? 1 : 0 };
}

function errorDict(reqId, err) {
  var code = err && err.code;
  var n = code === 'unreachable' ? C.ERR_UNREACHABLE
    : code === 'logged_out' ? C.ERR_LOGGED_OUT
    : code === 'not_configured' ? C.ERR_NOT_CONFIGURED
    : C.ERR_HTTP;
  return { REQ_ID: reqId, ERR_CODE: n, ERR_TEXT: capBytes(err && err.message, TEXT_MAX) };
}

// One counts dict, then one dict per type filter item, flattened across
// groups in order. TF_INDEX is the item's bit in the watch's TYPES mask.
function homeDicts(reqId, home) {
  var act = home.activity || {};
  var tasks = home.tasks || {};
  var res = home.resources || {};
  var out = [{
    REQ_ID: reqId,
    HOME_ACT_UNREAD: act.unread || 0,
    HOME_TASKS_OPEN: tasks.open || 0,
    HOME_TASKS_UNREAD: tasks.unread || 0,
    HOME_RES_COUNT: res.count || 0,
    HOME_RES_UNREAD: res.unread || 0,
    HOME_CMUX: home.cmux ? 1 : 0
  }];
  var index = 0;
  (home.type_filters || []).forEach(function(group) {
    (group.items || []).forEach(function(item) {
      out.push({
        REQ_ID: reqId,
        TF_INDEX: index++,
        TF_GROUP: capBytes(group.label, TEXT_MAX),
        TF_LABEL: capBytes(item.label, TEXT_MAX)
      });
    });
  });
  return out;
}

function detailDict(reqId, d) {
  return {
    REQ_ID: reqId,
    DETAIL_TITLE: capBytes(d.title, TITLE_MAX),
    DETAIL_SUB: capBytes(d.sub, SUB_MAX),
    DETAIL_BODY: capBytes(d.body, BODY_MAX),
    DETAIL_FLAGS: flagsOf(d)
  };
}

// undo is the server's undo object ({id, action, ...}) or falsy.
function toastDict(reqId, text, undo) {
  var d = { REQ_ID: reqId, TOAST_TEXT: capBytes(text, TEXT_MAX), TOAST_UNDO: undo ? 1 : 0 };
  if (undo) d.UNDO_ACTION = capBytes(undo.action || text, TEXT_MAX);
  return d;
}

function confirmDict(reqId, p) {
  var d = {
    REQ_ID: reqId,
    CONFIRM_TOTAL: p.total || 0,
    CONFIRM_SUMMARY: capBytes(p.summary, TEXT_MAX),
    CONFIRM_MORE: p.more || 0,
    CONFIRM_KEPT: p.kept || 0,
    CONFIRM_SLACK: p.slack_kept || 0
  };
  if (p.question) d.CONFIRM_TITLE = capBytes(p.question, TEXT_MAX);
  return d;
}

// filters is {bits, types}; typeKeys lists the type filter item keys in
// TF_INDEX order. Only what is set appears in the result.
function pickedTypes(types, typeKeys) {
  var picked = [];
  (typeKeys || []).forEach(function(key, i) {
    if (i < 32 && (types >>> i) & 1) picked.push(key);
  });
  return picked;
}

function filterQuery(filters, typeKeys) {
  var q = {};
  if (filters.bits & C.FB_UNREAD_ONLY) q.unread_only = '1';
  if (filters.bits & C.FB_HUMANS_ONLY) q.humans_only = '1';
  var picked = pickedTypes(filters.types, typeKeys);
  if (picked.length) q.types = picked.join(',');
  return q;
}

// The same filters as a mark all read scope's fields ({humans_only?,
// types?}). Unread only is left out: a mark all read implies it.
function filterScope(filters, typeKeys) {
  var s = {};
  if (filters.bits & C.FB_HUMANS_ONLY) s.humans_only = true;
  var picked = pickedTypes(filters.types, typeKeys);
  if (picked.length) s.types = picked;
  return s;
}

function taskViewParts(bits) {
  bits = bits || 0;
  var sort = TASK_SORTS[(bits >> C.TV_SORT_SHIFT) & 7] || TASK_SORTS[0];
  return {
    pin_in_progress: !!(bits & C.TV_PIN_IN_PROGRESS),
    pin_starred: !!(bits & C.TV_PIN_STARRED),
    show_completed: !!(bits & C.TV_SHOW_COMPLETED),
    include_archived: !!(bits & C.TV_INCLUDE_ARCHIVED),
    sort: sort
  };
}

// TASK_VIEW bits as the Tasks list's query parameters.
function taskViewQuery(bits) {
  var v = taskViewParts(bits);
  return {
    pin_in_progress: v.pin_in_progress ? '1' : '0',
    pin_starred: v.pin_starred ? '1' : '0',
    show_completed: v.show_completed ? '1' : '0',
    include_archived: v.include_archived ? '1' : '0',
    sort: v.sort
  };
}

// The same view as a mark all read scope's `view` object.
function taskViewScope(bits) {
  return taskViewParts(bits);
}

module.exports = {
  taskViewQuery: taskViewQuery,
  taskViewScope: taskViewScope,
  consts: C,
  flagsOf: flagsOf,
  rowDict: rowDict,
  endDict: endDict,
  errorDict: errorDict,
  homeDicts: homeDicts,
  detailDict: detailDict,
  toastDict: toastDict,
  confirmDict: confirmDict,
  filterQuery: filterQuery,
  filterScope: filterScope
};
// JS only (no proto.h twin); assigned apart so the drift test's key scan skips it.
module.exports.TASK_SORTS = TASK_SORTS;
