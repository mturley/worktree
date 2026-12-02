// worktree connectivity spike: the phone side (PebbleKit JS).
//
// Runs in the Pebble app on the phone. On Android that is a hidden WebView
// loaded from file://, so every request below is a cross-origin request from
// an opaque origin. Each probe answers one question and sends one line to the
// watch; the same lines go to the console (`pebble logs`).
//
// Settings (gear icon on the app's page in the Pebble app): the server's
// .local name, its LAN IP, the HTTPS port, the UI password and an optional
// plain-HTTP port. The password is kept only until a smartwatch login
// succeeds; after that only the token is kept.

var keys = require('message_keys');

var CMD_RUN = 1;
var CMD_FORGET = 2;
var STATE_RUNNING = 1;
var STATE_DONE = 2;
var TIMEOUT_MS = 10000;

// ---------- settings ----------

function loadConfig() {
  var cfg = {};
  try {
    cfg = JSON.parse(localStorage.getItem('config') || '{}');
  } catch (e) {
    cfg = {};
  }
  cfg.port = cfg.port || '8476';
  return cfg;
}

function saveConfig(cfg) {
  localStorage.setItem('config', JSON.stringify(cfg));
}

// ---------- sending to the watch, one message at a time ----------

var queue = [];
var sending = false;

function send(dict) {
  queue.push(dict);
  pump();
}

function pump() {
  if (sending || queue.length === 0) {
    return;
  }
  sending = true;
  var dict = queue.shift();
  Pebble.sendAppMessage(dict, function() {
    sending = false;
    pump();
  }, function(e) {
    console.log('send failed: ' + JSON.stringify(e));
    sending = false;
    pump();
  });
}

function line(text) {
  console.log('[spike] ' + text);
  var dict = {};
  dict[keys.LINE] = String(text).slice(0, 180);
  send(dict);
}

function setState(state) {
  var dict = {};
  dict[keys.STATE] = state;
  send(dict);
}

// ---------- HTTP ----------

// request calls done({status, ms, body, json, headerSeen, error}) exactly once.
// status 0 means the request never got an HTTP answer: name resolution,
// TLS, an unreachable host, or the Pebble app's own permission gate when it
// refuses before dialling (that one usually answers 403 with an empty body).
function request(method, url, opts, done) {
  opts = opts || {};
  var started = Date.now();
  var finished = false;
  var xhr = new XMLHttpRequest();

  function finish(result) {
    if (finished) {
      return;
    }
    finished = true;
    result.ms = Date.now() - started;
    done(result);
  }

  var timer = setTimeout(function() {
    try { xhr.abort(); } catch (e) {}
    finish({ status: 0, error: 'timeout' });
  }, TIMEOUT_MS);

  xhr.onload = function() {
    clearTimeout(timer);
    var body = xhr.responseText || '';
    var json = null;
    try { json = JSON.parse(body); } catch (e) {}
    var header = null;
    try { header = xhr.getResponseHeader('X-Worktree-Login-Required'); } catch (e) {}
    finish({ status: xhr.status, body: body, json: json, headerSeen: header });
  };
  xhr.onerror = function() {
    clearTimeout(timer);
    finish({ status: 0, error: 'network error' });
  };
  try {
    xhr.open(method, url);
    if (opts.token) {
      xhr.setRequestHeader('Authorization', 'Bearer ' + opts.token);
    }
    if (opts.body !== undefined) {
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.send(JSON.stringify(opts.body));
    } else {
      xhr.send();
    }
  } catch (e) {
    clearTimeout(timer);
    finish({ status: 0, error: 'threw: ' + e.message });
  }
}

function describe(r) {
  if (r.status === 0) {
    return 'FAIL ' + r.error + ' after ' + r.ms + 'ms';
  }
  var snippet = r.json && r.json.error ? r.json.error : (r.body || '').replace(/\s+/g, ' ').slice(0, 40);
  return 'HTTP ' + r.status + ' in ' + r.ms + 'ms' + (snippet ? ' "' + snippet + '"' : '');
}

// ---------- the probes ----------

// Each step is function(ctx, next). They run in order; ctx carries results.
function step_config(ctx, next) {
  var cfg = ctx.cfg;
  if (!cfg.host && !cfg.ip) {
    line('No server set. In the Pebble app, open worktree spike in your apps and tap Settings.');
    return ctx.stop();
  }
  line('host ' + (cfg.host || '-') + ' · ip ' + (cfg.ip || '-') + ' · port ' + cfg.port);
  var info = Pebble.getActiveWatchInfo ? Pebble.getActiveWatchInfo() : null;
  var ua = (navigator && navigator.userAgent) || '';
  line('phone: ' + (/Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'unknown') +
       (info ? ' · watch ' + info.platform : ''));
  next();
}

function step_permission(ctx, next) {
  if (!Pebble.permissions || !Pebble.permissions.query) {
    line('perm: Pebble.permissions not available');
    return next();
  }
  Promise.resolve(Pebble.permissions.query('LocalNetwork')).then(function(state) {
    line('perm LocalNetwork: ' + state);
    next();
  }, function(e) {
    line('perm query failed: ' + e);
    next();
  });
}

// Unauthenticated GET /api/session: the expected answer is 401 with the
// login-required header, which proves DNS + TLS + Host allowlist all work.
function probeSession(label, base, ctx, next) {
  request('GET', base + '/api/session', {}, function(r) {
    var ok = r.status === 401;
    line(label + ': ' + describe(r) + (ok ? ' (reached server)' : ''));
    if (ok) {
      line('  login header readable: ' + (r.headerSeen === '1' ? 'yes' : 'no'));
    }
    if (r.status === 400) {
      line('  400 = Host not in ui.allowed_hosts');
    }
    ctx.reach[label] = ok;
    if (ok && !ctx.base) {
      ctx.base = base;
    }
    next();
  });
}

function step_https_name(ctx, next) {
  if (!ctx.cfg.host) {
    return next();
  }
  probeSession('https .local', 'https://' + ctx.cfg.host + ':' + ctx.cfg.port, ctx, next);
}

function step_https_ip(ctx, next) {
  if (!ctx.cfg.ip) {
    return next();
  }
  probeSession('https IP', 'https://' + ctx.cfg.ip + ':' + ctx.cfg.port, ctx, next);
}

// Optional: any HTTP answer from a plain server on the LAN (e.g.
// `python3 -m http.server 8477` on the Mac) separates "the LAN is
// unreachable" from "TLS is refused".
function step_cleartext(ctx, next) {
  if (!ctx.cfg.ip || !ctx.cfg.clearPort) {
    return next();
  }
  request('GET', 'http://' + ctx.cfg.ip + ':' + ctx.cfg.clearPort + '/', {}, function(r) {
    line('http IP:' + ctx.cfg.clearPort + ': ' + describe(r));
    next();
  });
}

function step_pick(ctx, next) {
  if (!ctx.base) {
    line('Could not reach the server. Nothing more to try.');
    return ctx.stop();
  }
  line('using ' + ctx.base);
  next();
}

// The browser login, as a control. Expected: 403 from the forgery guard
// (Origin: null), which is why the smartwatch API exists.
function step_cookie_login(ctx, next) {
  if (!ctx.password) {
    return next();
  }
  request('POST', ctx.base + '/api/login', { body: { password: ctx.password } }, function(r) {
    line('browser login: ' + describe(r));
    if (r.status !== 200) {
      return next();
    }
    // It worked; does the cookie come back on the next request?
    request('GET', ctx.base + '/api/session', {}, function(r2) {
      line('  cookie kept: ' + (r2.status === 200 ? 'yes' : 'no (' + r2.status + ')'));
      next();
    });
  });
}

function step_watch_login(ctx, next) {
  if (ctx.token) {
    line('token: saved from an earlier run');
    return next();
  }
  if (!ctx.password) {
    line('No token and no password. Enter the password in settings.');
    return ctx.stop();
  }
  var info = Pebble.getActiveWatchInfo ? Pebble.getActiveWatchInfo() : null;
  var device = info && info.model ? info.model : 'Pebble';
  request('POST', ctx.base + '/api/smartwatch/login',
          { body: { password: ctx.password, device: device } }, function(r) {
    if (r.status === 200 && r.json && r.json.token) {
      ctx.token = r.json.token;
      localStorage.setItem('token', r.json.token);
      // The password has done its job.
      var cfg = loadConfig();
      delete cfg.password;
      saveConfig(cfg);
      line('watch login: OK as "' + r.json.label + '" in ' + r.ms + 'ms');
      return next();
    }
    line('watch login: ' + describe(r));
    if (r.status === 404 || r.status === 405) {
      line('  the server has no /api/smartwatch yet: install the branch build');
    }
    ctx.stop();
  });
}

function step_ping(ctx, next) {
  request('GET', ctx.base + '/api/smartwatch/ping', { token: ctx.token }, function(r) {
    if (r.status === 200 && r.json) {
      line('ping: OK in ' + r.ms + 'ms · ' + r.json.unread.count + ' unread');
      var dict = {};
      dict[keys.UNREAD] = r.json.unread.count;
      send(dict);
      return next();
    }
    line('ping: ' + describe(r));
    if (r.status === 401) {
      localStorage.removeItem('token');
      line('  token refused (revoked?); forgot it. Set the password again.');
    }
    ctx.stop();
  });
}

function step_latency(ctx, next) {
  var times = [];
  (function again() {
    if (times.length === 5) {
      times.sort(function(a, b) { return a - b; });
      line('5 pings: min ' + times[0] + ' · median ' + times[2] + ' · max ' + times[4] + 'ms');
      return next();
    }
    request('GET', ctx.base + '/api/smartwatch/ping', { token: ctx.token }, function(r) {
      if (r.status !== 200) {
        line('latency: ' + describe(r));
        return next();
      }
      times.push(r.ms);
      again();
    });
  })();
}

var STEPS = [step_config, step_permission, step_https_name, step_https_ip, step_cleartext,
             step_pick, step_cookie_login, step_watch_login, step_ping, step_latency];

var running = false;

function run() {
  if (running) {
    return;
  }
  running = true;
  var cfg = loadConfig();
  var ctx = {
    cfg: cfg,
    password: cfg.password || '',
    token: localStorage.getItem('token') || '',
    reach: {},
    base: ''
  };
  var i = 0;
  var stopped = false;
  ctx.stop = function() {
    if (stopped) {
      return;
    }
    stopped = true;
    running = false;
    line('-- done --');
    setState(STATE_DONE);
  };
  function next() {
    if (stopped) {
      return;
    }
    if (i >= STEPS.length) {
      return ctx.stop();
    }
    var stepFn = STEPS[i++];
    try {
      stepFn(ctx, next);
    } catch (e) {
      line('! ' + stepFn.name + ' threw: ' + e.message);
      ctx.stop();
    }
  }
  var clear = {};
  clear[keys.CLEAR] = 1;
  clear[keys.STATE] = STATE_RUNNING;
  send(clear);
  next();
}

// ---------- events ----------

Pebble.addEventListener('ready', function() {
  console.log('[spike] PebbleKit JS ready');
  run();
});

Pebble.addEventListener('appmessage', function(e) {
  var cmd = e.payload.CMD !== undefined ? e.payload.CMD : e.payload[keys.CMD];
  if (cmd === CMD_FORGET) {
    localStorage.removeItem('token');
    line('Token forgotten.');
  }
  if (cmd === CMD_RUN || cmd === CMD_FORGET) {
    run();
  }
});

Pebble.addEventListener('showConfiguration', function() {
  Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(configPage(loadConfig())));
});

Pebble.addEventListener('webviewclosed', function(e) {
  if (!e || !e.response) {
    return;
  }
  var incoming;
  try {
    incoming = JSON.parse(e.response);
  } catch (err) {
    console.log('[spike] bad settings response: ' + e.response);
    return;
  }
  var cfg = loadConfig();
  cfg.host = (incoming.host || '').trim();
  cfg.ip = (incoming.ip || '').trim();
  cfg.port = (incoming.port || '8476').trim();
  cfg.clearPort = (incoming.clearPort || '').trim();
  if (incoming.password) {
    cfg.password = incoming.password;
    // A new password means "log in again".
    localStorage.removeItem('token');
  }
  saveConfig(cfg);
  run();
});

// ---------- the settings page (a data: URL, no network needed) ----------

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, function(c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

function configPage(cfg) {
  var hasToken = !!localStorage.getItem('token');
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{font-family:sans-serif;margin:16px;background:#111;color:#eee}' +
    'label{display:block;margin:14px 0 4px;font-size:14px;color:#aaa}' +
    'input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:6px;' +
    'border:1px solid #444;background:#222;color:#eee}' +
    'button{margin-top:20px;width:100%;padding:12px;font-size:16px;border:0;border-radius:6px;' +
    'background:#3a7bd5;color:#fff}p{font-size:13px;color:#999}</style></head><body>' +
    '<h3>worktree spike</h3>' +
    '<label>.local name</label><input id="host" placeholder="my-mac.local" value="' + esc(cfg.host) + '">' +
    '<label>LAN IP</label><input id="ip" placeholder="192.168.1.20" inputmode="decimal" value="' + esc(cfg.ip) + '">' +
    '<label>HTTPS port</label><input id="port" inputmode="numeric" value="' + esc(cfg.port) + '">' +
    '<label>UI password</label><input id="password" type="password" placeholder="' +
    (hasToken ? 'logged in: leave empty to keep the token' : 'ui.password from config.yaml') + '">' +
    '<label>Plain-HTTP test port (optional)</label><input id="clearPort" inputmode="numeric" ' +
    'placeholder="e.g. 8477" value="' + esc(cfg.clearPort) + '">' +
    '<p>Use the names from <code>ui.allowed_hosts</code>. The optional port is for a throwaway ' +
    '<code>python3 -m http.server 8477</code> on the same machine.</p>' +
    '<button id="save">Save and run</button>' +
    '<script>document.getElementById("save").onclick=function(){var v={};' +
    '["host","ip","port","password","clearPort"].forEach(function(k){v[k]=document.getElementById(k).value;});' +
    'location.href="pebblejs://close#"+encodeURIComponent(JSON.stringify(v));};</script>' +
    '</body></html>';
}
