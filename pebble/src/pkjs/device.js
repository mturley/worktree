// The login's `device` label, from Pebble.getActiveWatchInfo().

function deviceName(watchInfo) {
  var model = watchInfo && watchInfo.model ? String(watchInfo.model) : '';
  if (!model) {
    return 'Pebble';
  }
  // Every Pebble Time 2 model name is pebble_time_2 plus a colour suffix.
  if (model.indexOf('pebble_time_2') === 0) {
    return 'Pebble Time 2';
  }
  return model.replace(/_/g, ' ');
}

module.exports = { deviceName: deviceName };
