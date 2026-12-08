// The request dispatcher: turns one watch request into the AppMessages that
// answer it. No Pebble globals: index.js passes in what it needs.
//
//   api   createApi(...)'s client
//   send  function(dict) -> Promise, createSender(...).send
//   now   function() -> ms since the epoch (for later requests)
//
// A request kind is one entry in `handlers`: run(payload, reqId) returns a
// promise of the dicts to send (each already carrying reqId). Anything it
// rejects with goes back to the watch as an errorDict for the same REQ_ID.
// `replay: true` marks a request that only reads, so it may be answered again
// (after a login) without side effects.

var protocol = require('./protocol');

var C = protocol.consts;

// Rows per list page, and the most rows the watch keeps (its ROWSTORE_MAX).
var PAGE_SIZE = 20;
var LIST_MAX = 100;

function notConfigured() {
  return { code: 'not_configured', message: 'Not configured' };
}

function createApp(deps) {
  var api = deps.api;
  var send = deps.send;

  var state = {
    // The type filter item keys from the last home, in TF_INDEX order, for
    // filterQuery.
    typeKeys: [],
    // The last request from the watch: the one it is waiting on.
    last: null,
    // How last was answered: null (not yet), 'ok' or 'error'.
    lastOutcome: null,
    // Per LIST kind, the rows sent to the watch (index -> row) and the next
    // page's cursor. Page 0 replaces the entry. A resource activity entry
    // also keeps the resource it lists ({type, id}).
    lists: {},
    // Per LIST kind, the newest list request's number: an older one's
    // answer is dropped (it would put rows under indexes the watch no longer
    // has).
    listSeq: {},
    // The newest mark's undo ({id, ...}) or null. One level deep: a new mark
    // replaces it, and an undo that reached the server uses it up.
    undo: null,
    // The id of the undo the watch last previewed, or null.
    undoPreview: null,
    // The newest mark all read preview's {token}, until a confirm uses it
    // (one use), or null. previewSeq numbers previews so an older one's late
    // answer can't put its token back.
    preview: null,
    previewSeq: 0
  };

  function typeKeysOf(res) {
    var keys = [];
    (res.type_filters || []).forEach(function(group) {
      (group.items || []).forEach(function(item) {
        keys.push(item.key);
      });
    });
    return keys;
  }

  function home(payload, reqId) {
    return api.get('/api/smartwatch/home').then(function(res) {
      res = res || {};
      state.typeKeys = typeKeysOf(res);
      return protocol.homeDicts(reqId, res);
    });
  }

  var LIST_PATHS = {};
  LIST_PATHS[C.LIST_ACTIVITY] = '/api/smartwatch/activity';
  LIST_PATHS[C.LIST_TASKS] = '/api/smartwatch/tasks';
  LIST_PATHS[C.LIST_RESOURCES] = '/api/smartwatch/resources';
  LIST_PATHS[C.LIST_RESOURCE_ACTIVITY] = '/api/smartwatch/activity';
  LIST_PATHS[C.LIST_TASK_ACTIVITY] = '/api/smartwatch/activity';

  // The resource a resource activity list is about: the remembered Resources
  // row at index, its id ("slack:C1:123.4") split on the first colon.
  function resourceAt(index) {
    var res = state.lists[C.LIST_RESOURCES];
    var row = res && res.rows[index];
    var id = row && typeof row.id === 'string' ? row.id : '';
    var colon = id.indexOf(':');
    if (colon <= 0) {
      return null;
    }
    return { type: id.slice(0, colon), id: id.slice(colon + 1) };
  }

  // The type filter keys a TYPES mask refers to. Before any home (PKJS
  // restarted under an open list) they are fetched first, without telling the
  // watch, so a type filter is never silently dropped.
  function ensureTypeKeys(types) {
    if (!types || state.typeKeys.length) {
      return Promise.resolve();
    }
    return api.get('/api/smartwatch/home').then(function(res) {
      state.typeKeys = typeKeysOf(res || {});
    });
  }

  function list(payload, reqId) {
    var kind = payload.LIST;
    var path = LIST_PATHS[kind];
    if (!path) {
      return Promise.reject({ code: 'http', message: 'Unknown list ' + kind });
    }
    var page = payload.PAGE || 0;
    var seq = (state.listSeq[kind] || 0) + 1;
    state.listSeq[kind] = seq;
    var entry;
    if (page === 0) {
      entry = { rows: [], next: '', resource: null, task: null, view: 0 };
      if (kind === C.LIST_TASKS) {
        entry.view = payload.TASK_VIEW || 0;
      }
      if (kind === C.LIST_TASK_ACTIVITY) {
        // The Tasks row at INDEX (never a heading).
        entry.task = rowFor({ LIST: C.LIST_TASKS, INDEX: payload.INDEX || 0 });
        if (!entry.task || !entry.task.id) {
          return Promise.reject(gone());
        }
      }
      if (kind === C.LIST_RESOURCE_ACTIVITY) {
        entry.resource = resourceAt(payload.INDEX || 0);
        if (!entry.resource) {
          return Promise.reject({ code: 'http', message: 'That resource is gone: go back and reopen it' });
        }
      }
    } else {
      entry = state.lists[kind];
      if (!entry) {
        // PKJS restarted mid-list: its rows (and so the watch's indexes) are
        // gone. The watch reloads from page 0 on this error.
        return Promise.reject({ code: 'http', message: 'The list changed: reloading' });
      }
    }
    var filtered = kind === C.LIST_ACTIVITY || kind === C.LIST_RESOURCE_ACTIVITY ||
      kind === C.LIST_TASK_ACTIVITY;
    var types = filtered ? payload.TYPES || 0 : 0;
    function stale() {
      return state.listSeq[kind] !== seq || (page > 0 && state.lists[kind] !== entry);
    }
    return ensureTypeKeys(types).then(function() {
      var query;
      if (filtered) {
        query = protocol.filterQuery({ bits: payload.FILTERS || 0, types: types }, state.typeKeys);
        query.limit = String(PAGE_SIZE);
        if (page > 0 && entry.next) {
          query.before = entry.next;
        }
        if (entry.resource) {
          query.type = entry.resource.type;
          query.id = entry.resource.id;
        }
        if (entry.task) {
          query.task_id = String(entry.task.id);
        }
      } else if (kind === C.LIST_TASKS) {
        query = protocol.taskViewQuery(entry.view);
      }
      return api.get(path, query);
    }).then(function(res) {
      if (stale()) {
        return [];
      }
      res = res || {};
      // Page 0 takes over only now, so a failed reload keeps the rows the
      // watch may still show.
      state.lists[kind] = entry;
      var dicts = [];
      (res.rows || []).forEach(function(row) {
        var index = entry.rows.length;
        if (index >= LIST_MAX) {
          return;
        }
        entry.rows.push(row);
        dicts.push(protocol.rowDict(reqId, index, row));
      });
      entry.next = typeof res.next === 'string' ? res.next : '';
      var more = entry.next !== '' && entry.rows.length < LIST_MAX;
      dicts.push(protocol.endDict(reqId, entry.rows.length, more));
      return dicts;
    }, function(err) {
      if (stale()) {
        return [];
      }
      throw err;
    });
  }

  // The remembered row a detail or action request names (LIST + INDEX), or
  // null: the list was reloaded or PKJS restarted since the watch showed it.
  function rowFor(payload) {
    var entry = state.lists[payload.LIST];
    var row = entry && entry.rows[payload.INDEX];
    // A heading row is never a target.
    return row && row.kind !== 'H' ? row : null;
  }

  function gone() {
    return { code: 'http', message: 'That item is gone: go back and reopen it' };
  }

  // A task's detail text: its description, then the subtask and blocker
  // counts when there are any, then its links one per line.
  function taskBody(t) {
    var counts = [];
    if (t.subtasks_total > 0) {
      counts.push('Subtasks ' + (t.subtasks_done || 0) + '/' + t.subtasks_total);
    }
    if (t.open_blockers > 0) {
      counts.push(t.open_blockers + ' blocked');
    }
    var parts = [];
    if (t.description) parts.push(t.description);
    if (counts.length) parts.push(counts.join(' \u00b7 '));
    var subs = (t.subtasks || []).map(function(s) {
      return (s.checked ? '[x] ' : '[ ] ') + s.text;
    });
    if (t.subtasks_more > 0) subs.push('\u2026 and ' + t.subtasks_more + ' more');
    if (subs.length) parts.push(subs.join('\n'));
    if (t.links && t.links.length) parts.push(t.links.join('\n'));
    return parts.join('\n\n');
  }

  function detail(payload, reqId) {
    var row = rowFor(payload);
    if (!row || payload.LIST === C.LIST_RESOURCES) {
      return Promise.reject(gone());
    }
    var taskId = payload.LIST === C.LIST_TASKS ? row.id : row.task_id;
    if (taskId) {
      return api.get('/api/smartwatch/task', { id: String(taskId) }).then(function(t) {
        t = t || {};
        return [protocol.detailDict(reqId, {
          title: t.title, sub: t.sub, body: taskBody(t), kind: t.kind, unread: t.unread,
          can_mark: t.can_mark, cmux_switchable: t.cmux_switchable, task_id: t.task_id
        })];
      });
    }
    return api.get('/api/smartwatch/event', { id: String(row.id) }).then(function(e) {
      e = e || {};
      // The list's row may predate a rewrite of the event; a mark needs the
      // current timestamp.
      if (typeof e.mark_ts === 'string') {
        row.mark_ts = e.mark_ts;
      }
      // Mark all read from this detail covers the event's resource.
      var resource = resourceOf(e);
      if (resource) {
        row.resource = resource;
      }
      return [protocol.detailDict(reqId, {
        title: e.title, sub: e.sub, body: e.body, kind: e.kind, unread: e.unread,
        can_mark: e.can_mark, cmux_switchable: e.cmux_switchable
      })];
    });
  }

  // The {kind, id} the server's open-desktop and cmux-switch routes take for
  // what a REQ_ACTION names: a remembered row (LIST + INDEX), or with INDEX < 0
  // a resource activity list's own resource. Null when it is not remembered.
  function itemFor(payload) {
    var kind = payload.LIST;
    var index = typeof payload.INDEX === 'number' ? payload.INDEX : -1;
    if (index < 0) {
      var entry = state.lists[kind];
      var r = kind === C.LIST_RESOURCE_ACTIVITY && entry && entry.resource;
      if (kind === C.LIST_TASK_ACTIVITY && entry && entry.task) {
        return { kind: 'task', id: String(entry.task.id) };
      }
      return r ? { kind: 'resource', id: r.type + ':' + r.id } : null;
    }
    var row = rowFor(payload);
    if (!row) {
      return null;
    }
    if (kind === C.LIST_RESOURCES) {
      return { kind: 'resource', id: row.id };
    }
    if (kind === C.LIST_TASKS) {
      return { kind: 'task', id: String(row.id) };
    }
    return row.task_id ? { kind: 'task', id: String(row.task_id) } : { kind: 'event', id: row.id };
  }

  // Open on desktop / Switch cmux. Neither is undoable, so the toast offers no
  // undo and the pending one stays. A refusal by the server (cmux off, no
  // workspace, an item that is gone) is the toast's text.
  function takeToDesktop(payload, reqId) {
    var item = itemFor(payload);
    if (!item) {
      return Promise.reject(gone());
    }
    var open = payload.ACTION === C.ACT_OPEN_DESKTOP;
    return api.post(open ? '/api/smartwatch/open-desktop' : '/api/smartwatch/cmux-switch', item)
      .then(function(res) {
        var text = open ? 'Opened on desktop'
          : 'Switched to ' + (res && res.workspace ? res.workspace : 'workspace');
        return [protocol.toastDict(reqId, text, false)];
      }, function(err) {
        if (err && err.code === 'http') {
          return [protocol.toastDict(reqId, err.message, false)];
        }
        throw err;
      });
  }

  // Marks the event row read or unread. The remembered row's unread follows
  // the server's answer, and the watch gets the row's new flags to update its
  // own copy of the list row and the detail's. A refusal by the server (not an
  // unreachable or logged-out one) is a toast, not an error screen.
  function action(payload, reqId) {
    if (payload.ACTION === C.ACT_OPEN_DESKTOP || payload.ACTION === C.ACT_CMUX) {
      return takeToDesktop(payload, reqId);
    }
    var row = rowFor(payload);
    var read = payload.ACTION === C.ACT_READ;
    if (!row || (!read && payload.ACTION !== C.ACT_UNREAD)) {
      return Promise.reject(gone());
    }
    if (row.kind === 'S' || !row.can_mark || row.task_id || !row.mark_ts) {
      return Promise.reject({ code: 'http', message: 'This can\'t be marked' });
    }
    return api.post(read ? '/api/smartwatch/event-read' : '/api/smartwatch/event-unread',
      { id: row.id, ts: row.mark_ts }).then(function(res) {
      row.unread = res && typeof res.unread === 'boolean' ? res.unread : !read;
      state.undo = res && res.undo && res.undo.id ? res.undo : null;
      var toast = protocol.toastDict(reqId, read ? 'Marked read' : 'Marked unread', state.undo);
      toast.DETAIL_FLAGS = protocol.flagsOf(row);
      return [toast];
    }, function(err) {
      if (err && err.code === 'http') {
        return [protocol.toastDict(reqId, err.message, false)];
      }
      throw err;
    });
  }

  // Undoes the remembered mark, only after REQ_UNDO_PREVIEW showed it (none
  // on record: a toast, no POST). Anything the server answers (done, changed
  // since, too late) uses the undo up and is a toast; a server that could not
  // be reached keeps it for another try. The watch reloads what it shows.
  function undo(payload, reqId) {
    var u = state.undo;
    var previewed = state.undoPreview;
    state.undoPreview = null;
    if (!u) {
      return Promise.resolve([protocol.toastDict(reqId, 'Nothing to undo', false)]);
    }
    if (previewed === null) {
      return Promise.resolve([protocol.toastDict(reqId, 'Open Undo from the menu to confirm it', false)]);
    }
    if (previewed !== u.id) {
      return Promise.resolve([protocol.toastDict(reqId, 'That undo was replaced', false)]);
    }
    return api.post('/api/smartwatch/undo', { id: u.id }).then(function() {
      if (state.undo === u) state.undo = null;
      return [protocol.toastDict(reqId, 'Undone', false)];
    }, function(err) {
      if (!err || err.code !== 'http') {
        throw err;
      }
      if (state.undo === u) state.undo = null;
      var text = err.message;
      if (err.status === 410) {
        text = 'Too late to undo';
      } else if (err.status === 409 && !/^\d+ of \d+/.test(text)) {
        // A single entry changed; a multi-entry undo's message names the count.
        text = "Couldn't undo: it changed since";
      }
      return [protocol.toastDict(reqId, text, false)];
    });
  }

  // Asks the server what the remembered undo would change. The answer is
  // markPreview's shape: the confirmation, its rows (remembered as
  // LIST_CONFIRM) and an end. REQ_UNDO then undoes what was shown, or says
  // it was replaced by a newer mark.
  function undoPreview(payload, reqId) {
    var u = state.undo;
    if (!u) {
      return Promise.resolve([protocol.toastDict(reqId, 'Nothing to undo', false)]);
    }
    return api.get('/api/smartwatch/undo/preview', { id: String(u.id) }).then(function(p) {
      p = p || {};
      state.undoPreview = u.id;
      var entry = { rows: [], next: '', resource: null };
      state.lists[C.LIST_CONFIRM] = entry;
      var dicts = [protocol.confirmDict(reqId, p)];
      (p.rows || []).forEach(function(row) {
        dicts.push(protocol.rowDict(reqId, entry.rows.length, row));
        entry.rows.push(row);
      });
      dicts.push(protocol.endDict(reqId, entry.rows.length, p.more > 0));
      return dicts;
    }, function(err) {
      if (!err || err.code !== 'http' || err.status !== 410) {
        throw err;
      }
      if (state.undo === u) state.undo = null;
      return [protocol.toastDict(reqId, 'Too late to undo', false)];
    });
  }

  // ---------- mark all read ----------

  function resourceOf(e) {
    var r = e && e.resource;
    return r && r.type && r.id ? { type: String(r.type), id: String(r.id) } : null;
  }

  // An event row's resource: remembered from its detail, or read now.
  function eventResource(row) {
    if (row.resource) {
      return Promise.resolve(row.resource);
    }
    return api.get('/api/smartwatch/event', { id: String(row.id) }).then(function(e) {
      var r = resourceOf(e);
      if (!r) {
        throw gone();
      }
      row.resource = r;
      return r;
    });
  }

  function resourceScope(r) {
    return { kind: 'resource', type: r.type, id: r.id };
  }

  // The mark all read scope of the screen a REQ_PREVIEW comes from (spec
  // "Scope by screen"). LIST 0 is Home; INDEX >= 0 names a row (an event or
  // task detail, or the Resources list's selected resource), and INDEX < 0
  // the list itself, as filtered.
  function markScope(payload) {
    var kind = payload.LIST || 0;
    var index = typeof payload.INDEX === 'number' && payload.INDEX >= 0 ? payload.INDEX : -1;
    if (!kind) {
      return Promise.resolve({ kind: 'all' });
    }
    if (index >= 0) {
      if (kind === C.LIST_RESOURCES) {
        var r = resourceAt(index);
        return r ? Promise.resolve(resourceScope(r)) : Promise.reject(gone());
      }
      var row = rowFor(payload);
      if (!row || !LIST_PATHS[kind]) {
        return Promise.reject(gone());
      }
      var taskId = kind === C.LIST_TASKS ? row.id : row.task_id;
      if (taskId) {
        return Promise.resolve({ kind: 'task', task_id: Number(taskId) });
      }
      return eventResource(row).then(resourceScope);
    }
    if (kind === C.LIST_TASKS) {
      // The view the list was last loaded with.
      var tasks = state.lists[kind];
      if (!tasks) {
        return Promise.reject(gone());
      }
      return Promise.resolve({ kind: 'tasks', view: protocol.taskViewScope(tasks.view) });
    }
    var scope;
    if (kind === C.LIST_ACTIVITY) {
      scope = { kind: 'activity' };
    } else if (kind === C.LIST_RESOURCE_ACTIVITY) {
      var entry = state.lists[kind];
      if (!entry || !entry.resource) {
        return Promise.reject(gone());
      }
      scope = resourceScope(entry.resource);
    } else if (kind === C.LIST_TASK_ACTIVITY) {
      var tentry = state.lists[kind];
      if (!tentry || !tentry.task) {
        return Promise.reject(gone());
      }
      scope = { kind: 'task_activity', task_id: Number(tentry.task.id) };
    } else {
      return Promise.reject({ code: 'http', message: 'Nothing to mark here' });
    }
    var filters = { bits: payload.FILTERS || 0, types: payload.TYPES || 0 };
    return ensureTypeKeys(filters.types).then(function() {
      var f = protocol.filterScope(filters, state.typeKeys);
      for (var k in f) {
        scope[k] = f[k];
      }
      return scope;
    });
  }

  // Asks the server what a mark all read would mark here. Nothing: a toast.
  // Otherwise the confirmation, its rows (remembered as LIST_CONFIRM) and an
  // end; the token stays here for REQ_CONFIRM.
  function markPreview(payload, reqId) {
    var seq = ++state.previewSeq;
    state.preview = null;
    return markScope(payload).then(function(scope) {
      return api.post('/api/smartwatch/mark-all/preview', scope);
    }).then(function(p) {
      if (seq !== state.previewSeq) {
        return [];
      }
      p = p || {};
      if (!p.total || !p.token) {
        return [protocol.toastDict(reqId, 'Nothing unread here', false)];
      }
      state.preview = { token: p.token };
      var entry = { rows: [], next: '', resource: null };
      state.lists[C.LIST_CONFIRM] = entry;
      var dicts = [protocol.confirmDict(reqId, p)];
      (p.rows || []).forEach(function(row) {
        dicts.push(protocol.rowDict(reqId, entry.rows.length, row));
        entry.rows.push(row);
      });
      dicts.push(protocol.endDict(reqId, entry.rows.length, p.more > 0));
      return dicts;
    });
  }

  // Marks what the newest preview listed. Any server answer uses the token
  // up; an unreachable server keeps it for another try (a token that did
  // land answers 410 then). The answer's CONFIRM_TOTAL tells the watch that
  // something was marked.
  function markConfirm(payload, reqId) {
    var p = state.preview;
    if (!p) {
      return Promise.resolve([protocol.toastDict(reqId, 'That preview expired', false)]);
    }
    return api.post('/api/smartwatch/mark-all', { token: p.token }).then(function(res) {
      res = res || {};
      if (state.preview === p) state.preview = null;
      var marked = res.marked || 0;
      state.undo = res.undo && res.undo.id ? res.undo : null;
      var text = res.error ? marked + ' marked; some failed' : 'Marked ' + marked + ' read';
      var toast = protocol.toastDict(reqId, text, state.undo);
      toast.CONFIRM_TOTAL = marked;
      return [toast];
    }, function(err) {
      if (!err || err.code !== 'http') {
        throw err;
      }
      if (state.preview === p) state.preview = null;
      var text = err.status === 410 ? 'That preview expired' : err.message;
      return [protocol.toastDict(reqId, text, false)];
    });
  }

  var handlers = {};
  handlers[C.REQ_HOME] = { run: home, replay: true };
  handlers[C.REQ_LIST] = { run: list, replay: true };
  handlers[C.REQ_DETAIL] = { run: detail, replay: true };
  // A mark is never answered again after a settings save: it may have landed.
  handlers[C.REQ_ACTION] = { run: action, replay: false };
  handlers[C.REQ_UNDO] = { run: undo, replay: false };
  handlers[C.REQ_UNDO_PREVIEW] = { run: undoPreview, replay: true };
  // A preview only reads (its token is one more pinned set, unused).
  handlers[C.REQ_PREVIEW] = { run: markPreview, replay: true };
  handlers[C.REQ_CONFIRM] = { run: markConfirm, replay: false };
  // anon: runs without a token too (forgetting one that is gone is a no-op).
  handlers[C.REQ_LOGOUT] = { run: logout, replay: false, anon: true };

  // Forgets the token and everything remembered under it. The watch is then
  // told it is not configured, like a first launch. What the next settings
  // save re-answers is Home, under this request's id: Home is the screen that
  // asked, and it is the one thing a fresh login should fill.
  function logout(payload, reqId) {
    api.forget();
    state.typeKeys = [];
    state.lists = {};
    state.listSeq = {};
    state.undo = null;
    state.undoPreview = null;
    state.preview = null;
    state.previewSeq++;
    state.last = { REQ: C.REQ_HOME, REQ_ID: reqId };
    return Promise.reject(notConfigured());
  }

  function sendAll(dicts) {
    return dicts.reduce(function(chain, dict) {
      return chain.then(function() { return send(dict); });
    }, Promise.resolve());
  }

  function handle(payload) {
    payload = payload || {};
    var reqId = payload.REQ_ID;
    var h = handlers[payload.REQ];
    state.last = payload;
    state.lastOutcome = null;
    var work;
    if (!h) {
      work = Promise.reject({ code: 'http', message: 'Unknown request ' + payload.REQ });
    } else if (!h.anon && !api.hasToken()) {
      work = Promise.reject(notConfigured());
    } else {
      work = Promise.resolve().then(function() { return h.run(payload, reqId); });
    }
    function outcome(o) {
      if (state.last === payload) {
        state.lastOutcome = o;
      }
    }
    return work.then(function(dicts) {
      outcome('ok');
      return sendAll(dicts);
    }, function(err) {
      outcome('error');
      return sendAll([protocol.errorDict(reqId, err)]);
    });
  }

  // Answers the request the watch is waiting on again, if it only reads and
  // was not already answered successfully (it may never have been answered).
  function replayLast() {
    var last = state.last;
    if (!last || state.lastOutcome === 'ok' || !handlers[last.REQ] || !handlers[last.REQ].replay) {
      return Promise.resolve();
    }
    return handle(last);
  }

  function answerLastWithError(err) {
    if (!state.last) {
      return Promise.resolve();
    }
    state.lastOutcome = 'error';
    return sendAll([protocol.errorDict(state.last.REQ_ID, err)]);
  }

  // settings is parseSettings(...)'s result. A password means log in again
  // (the new host and port are saved only by a successful login). Without
  // one the token stays, which only makes sense for the same server: a new
  // host or port is refused and the old settings kept. Then the request the
  // watch is waiting on is answered afresh if it failed, so its screen leaves
  // "Open worktree's Settings…".
  function saveSettings(settings, device) {
    if (!settings.password) {
      var saved = api.config();
      if (settings.host !== saved.host || String(settings.port) !== saved.port) {
        return answerLastWithError({ code: 'http', message: 'Enter the password to switch servers' });
      }
      return replayLast();
    }
    return api.login(settings.host, settings.port, settings.password, device)
      .then(replayLast, answerLastWithError);
  }

  return {
    handle: handle,
    saveSettings: saveSettings,
    typeKeys: function() { return state.typeKeys.slice(); },
    // The rows remembered for a LIST kind, by index (for detail and action
    // requests, which name a row by its index).
    listRows: function(kind) {
      var entry = state.lists[kind];
      return entry ? entry.rows.slice() : [];
    }
  };
}

module.exports = { createApp: createApp };
