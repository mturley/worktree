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
    listSeq: {}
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
      entry = { rows: [], next: '', resource: null };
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
    var filtered = kind === C.LIST_ACTIVITY || kind === C.LIST_RESOURCE_ACTIVITY;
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

  var handlers = {};
  handlers[C.REQ_HOME] = { run: home, replay: true };
  handlers[C.REQ_LIST] = { run: list, replay: true };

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
    } else if (!api.hasToken()) {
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
