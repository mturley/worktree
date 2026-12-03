// worktree for Pebble: the phone side (PebbleKit JS). Only Pebble glue lives
// here; the logic is in app.js and the modules it uses, which Node tests.
//
// Runs in the Pebble app on the phone (on Android a hidden WebView loaded from
// file://). PKJS starts and stops with the watch app.

var keys = require('message_keys');
var createApi = require('./api').createApi;
var createSender = require('./sender').createSender;
var createApp = require('./app').createApp;
var deviceName = require('./device').deviceName;
var settingsPage = require('./settings_page');

// AppMessage payloads arrive keyed by name or by number depending on the
// Pebble app; app.js reads names, and sends go out by number.
function byName(payload) {
  var out = {};
  Object.keys(keys).forEach(function(name) {
    if (payload[name] !== undefined) {
      out[name] = payload[name];
    } else if (payload[keys[name]] !== undefined) {
      out[name] = payload[keys[name]];
    }
  });
  return out;
}

function byNumber(dict) {
  var out = {};
  Object.keys(dict).forEach(function(name) {
    if (keys[name] === undefined) {
      console.log('[worktree] dropping undeclared key ' + name);
      return;
    }
    out[keys[name]] = dict[name];
  });
  return out;
}

var api = createApi({
  xhr: function() { return new XMLHttpRequest(); },
  storage: localStorage
});

var sender = createSender(function(dict, ok, fail) {
  Pebble.sendAppMessage(byNumber(dict), ok, fail);
});

var app = createApp({
  api: api,
  send: sender.send,
  now: function() { return Date.now(); }
});

function logFailure(what) {
  return function(e) {
    console.log('[worktree] ' + what + ' failed: ' + (e && e.message ? e.message : JSON.stringify(e)));
  };
}

function savedConfig() {
  try {
    var cfg = JSON.parse(localStorage.getItem('config') || '{}');
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch (e) {
    return {};
  }
}

Pebble.addEventListener('ready', function() {
  console.log('[worktree] PebbleKit JS ready');
  // An upgrade over the connectivity spike leaves its password in storage.
  var scrubbed = settingsPage.scrubConfig(savedConfig());
  if (scrubbed) {
    try {
      localStorage.setItem('config', JSON.stringify(scrubbed));
    } catch (e) {
      console.log('[worktree] could not scrub the old config');
    }
  }
});

Pebble.addEventListener('appmessage', function(e) {
  app.handle(byName(e.payload || {})).catch(logFailure('answer'));
});

Pebble.addEventListener('showConfiguration', function() {
  // The page holds raw '#' characters, so the whole of it is encoded.
  Pebble.openURL('data:text/html;charset=utf-8,' +
    encodeURIComponent(settingsPage.settingsHtml(savedConfig(), api.hasToken())));
});

Pebble.addEventListener('webviewclosed', function(e) {
  if (!e || !e.response) {
    return; // closed with Back
  }
  var settings;
  try {
    settings = settingsPage.parseSettings(e.response);
  } catch (err) {
    console.log('[worktree] bad settings response');
    return;
  }
  var info = Pebble.getActiveWatchInfo ? Pebble.getActiveWatchInfo() : null;
  app.saveSettings(settings, deviceName(info)).catch(logFailure('settings'));
});
