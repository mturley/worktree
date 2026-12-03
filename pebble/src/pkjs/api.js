// The smartwatch API client: bearer auth over XMLHttpRequest with our own
// 10 s timeout (XHR's `timeout` does not exist on iOS).
//
// Everything platform-specific is injected so Node tests can fake it:
//   xhr      factory returning an XMLHttpRequest-like object
//   storage  getItem/setItem/removeItem (localStorage's shape)
//   setTimeout/clearTimeout  optional, default to the globals
//   now      accepted for symmetry; unused

var TIMEOUT_MS = 10000;

function ApiError(status, code, message) {
  var e = new Error(message);
  e.name = 'ApiError';
  e.status = status;
  e.code = code;
  return e;
}

function queryString(query) {
  var parts = [];
  Object.keys(query || {}).forEach(function(k) {
    var v = query[k];
    if (v === undefined || v === null) {
      return;
    }
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  });
  return parts.length ? '?' + parts.join('&') : '';
}

function createApi(deps) {
  var storage = deps.storage;
  var setT = deps.setTimeout || function(fn, ms) { return setTimeout(fn, ms); };
  var clearT = deps.clearTimeout || function(id) { clearTimeout(id); };

  function readConfig() {
    try {
      var cfg = JSON.parse(storage.getItem('config') || '{}');
      return cfg && typeof cfg === 'object' ? cfg : {};
    } catch (e) {
      return {};
    }
  }

  function baseUrl(host, port) {
    return 'https://' + host + ':' + (port || '8476');
  }

  // call resolves with the parsed JSON body of a 2xx answer.
  function call(method, base, path, opts) {
    return new Promise(function(resolve, reject) {
      var settled = false;
      var x = deps.xhr();
      var timer;

      function settle(fn, arg) {
        if (settled) {
          return;
        }
        settled = true;
        clearT(timer);
        fn(arg);
      }

      timer = setT(function() {
        try { x.abort(); } catch (e) {}
        settle(reject, ApiError(0, 'unreachable', 'timeout'));
      }, TIMEOUT_MS);

      x.onerror = function() {
        settle(reject, ApiError(0, 'unreachable', 'network error'));
      };
      x.onload = function() {
        var status = x.status;
        var json = null;
        try { json = JSON.parse(x.responseText || ''); } catch (e) {}
        if (status === 0) {
          return settle(reject, ApiError(0, 'unreachable', 'no answer'));
        }
        if (status >= 200 && status < 300) {
          return settle(resolve, json);
        }
        if (status === 401 && opts.authed) {
          storage.removeItem('token');
          return settle(reject, ApiError(401, 'logged_out', 'logged out'));
        }
        var message = json && typeof json.error === 'string' ? json.error : 'HTTP ' + status;
        settle(reject, ApiError(status, 'http', message));
      };

      try {
        x.open(method, base + path + queryString(opts.query));
        if (opts.authed) {
          x.setRequestHeader('Authorization', 'Bearer ' + (storage.getItem('token') || ''));
        }
        if (opts.body !== undefined) {
          x.setRequestHeader('Content-Type', 'application/json');
          x.send(JSON.stringify(opts.body));
        } else {
          x.send();
        }
      } catch (e) {
        settle(reject, ApiError(0, 'unreachable', e && e.message ? e.message : 'send failed'));
      }
    });
  }

  function authed(method, path, opts) {
    var cfg = readConfig();
    if (!cfg.host) {
      return Promise.reject(ApiError(0, 'unreachable', 'no server configured'));
    }
    opts.authed = true;
    return call(method, baseUrl(cfg.host, cfg.port), path, opts);
  }

  return {
    // login never stores the password; only the token it is answered with.
    login: function(host, port, password, device) {
      return call('POST', baseUrl(host, port), '/api/smartwatch/login',
                  { body: { password: password, device: device }, authed: false })
        .then(function(res) {
          if (!res || !res.token) {
            throw ApiError(200, 'http', 'login answered without a token');
          }
          storage.setItem('config', JSON.stringify({ host: host, port: port }));
          storage.setItem('token', res.token);
          return { label: res.label };
        });
    },
    get: function(path, query) {
      return authed('GET', path, { query: query });
    },
    post: function(path, body) {
      return authed('POST', path, { body: body === undefined ? {} : body });
    },
    // The server the token belongs to: {host, port}, port defaulting to 8476;
    // host is "" before the first login.
    config: function() {
      var cfg = readConfig();
      return { host: cfg.host || '', port: String(cfg.port || '8476') };
    },
    hasToken: function() {
      return !!storage.getItem('token');
    },
    forget: function() {
      storage.removeItem('token');
    }
  };
}

module.exports = { createApi: createApi, ApiError: ApiError };
