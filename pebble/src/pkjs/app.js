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
    last: null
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
    var work;
    if (!h) {
      work = Promise.reject({ code: 'http', message: 'Unknown request ' + payload.REQ });
    } else if (!api.hasToken()) {
      work = Promise.reject(notConfigured());
    } else {
      work = Promise.resolve().then(function() { return h.run(payload, reqId); });
    }
    return work.then(sendAll, function(err) {
      return sendAll([protocol.errorDict(reqId, err)]);
    });
  }

  // Answers the request the watch is waiting on again, if it only reads.
  function replayLast() {
    var last = state.last;
    if (!last || !handlers[last.REQ] || !handlers[last.REQ].replay) {
      return Promise.resolve();
    }
    return handle(last);
  }

  // settings is parseSettings(...)'s result. A password means log in again;
  // without one the saved token stays. Either way the watch's pending request
  // is answered afresh, so its screen leaves "Open worktree's Settings…".
  function saveSettings(settings, device) {
    if (!settings.password) {
      return replayLast();
    }
    return api.login(settings.host, settings.port, settings.password, device)
      .then(replayLast, function(err) {
        if (!state.last) {
          return undefined;
        }
        return sendAll([protocol.errorDict(state.last.REQ_ID, err)]);
      });
  }

  return {
    handle: handle,
    saveSettings: saveSettings,
    typeKeys: function() { return state.typeKeys.slice(); }
  };
}

module.exports = { createApp: createApp };
