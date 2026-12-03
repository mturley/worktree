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
    lastOutcome: null
  };

  function home(payload, reqId) {
    return api.get('/api/smartwatch/home').then(function(res) {
      res = res || {};
      var keys = [];
      (res.type_filters || []).forEach(function(group) {
        (group.items || []).forEach(function(item) {
          keys.push(item.key);
        });
      });
      state.typeKeys = keys;
      return protocol.homeDicts(reqId, res);
    });
  }

  var handlers = {};
  handlers[C.REQ_HOME] = { run: home, replay: true };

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
    typeKeys: function() { return state.typeKeys.slice(); }
  };
}

module.exports = { createApp: createApp };
