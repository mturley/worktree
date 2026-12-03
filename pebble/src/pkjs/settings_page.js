// The settings page (a data: URL, no network needed) and its response.

var DEFAULT_PORT = '8476';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function settingsHtml(config, hasToken) {
  config = config || {};
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{font-family:sans-serif;margin:16px;background:#111;color:#eee}' +
    'label{display:block;margin:14px 0 4px;font-size:14px;color:#aaa}' +
    'input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:6px;' +
    'border:1px solid #444;background:#222;color:#eee}' +
    'button{margin-top:20px;width:100%;padding:12px;font-size:16px;border:0;border-radius:6px;' +
    'background:#3a7bd5;color:#fff}p{font-size:13px;color:#999}</style></head><body>' +
    '<h3>worktree</h3>' +
    '<label>.local name</label><input id="host" placeholder="my-mac.local" value="' +
    esc(config.host) + '">' +
    '<label>HTTPS port</label><input id="port" inputmode="numeric" value="' +
    esc(config.port || DEFAULT_PORT) + '">' +
    '<label>UI password</label><input id="password" type="password" placeholder="' +
    (hasToken ? 'Logged in: leave empty to keep the token' : 'ui.password from config.yaml') + '">' +
    '<p>The password is sent once to log in and is never stored on the phone.</p>' +
    '<button id="save">Save</button>' +
    '<script>document.getElementById("save").onclick=function(){var v={};' +
    '["host","port","password"].forEach(function(k){v[k]=document.getElementById(k).value;});' +
    'location.href="pebblejs://close#"+encodeURIComponent(JSON.stringify(v));};</script>' +
    '</body></html>';
}

// parseSettings reads the webviewclosed response. It throws on bad JSON.
function parseSettings(response) {
  var raw = JSON.parse(response);
  if (!raw || typeof raw !== 'object') {
    throw new Error('settings response is not an object');
  }
  function str(v) {
    return String(v == null ? '' : v).trim();
  }
  return {
    host: str(raw.host),
    port: str(raw.port) || DEFAULT_PORT,
    password: raw.password == null ? '' : String(raw.password)
  };
}

// The connectivity spike kept the password, a raw IP and a plain-HTTP port in
// localStorage 'config'. scrubConfig returns the config without them (host and
// port stay), or null when there is nothing to remove.
var SPIKE_KEYS = ['password', 'ip', 'clearPort'];

function scrubConfig(config) {
  if (!config || typeof config !== 'object') {
    return null;
  }
  var found = SPIKE_KEYS.some(function(k) {
    return Object.prototype.hasOwnProperty.call(config, k);
  });
  if (!found) {
    return null;
  }
  var out = {};
  Object.keys(config).forEach(function(k) {
    if (SPIKE_KEYS.indexOf(k) < 0) {
      out[k] = config[k];
    }
  });
  return out;
}

module.exports = { settingsHtml: settingsHtml, parseSettings: parseSettings, scrubConfig: scrubConfig };
