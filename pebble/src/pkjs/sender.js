// A FIFO queue with one AppMessage in flight at a time.
//
// sendFn has Pebble.sendAppMessage's shape: sendFn(dict, ok, fail). A failure
// rejects that send's promise and the queue moves on to the next one.

function createSender(sendFn) {
  var queue = [];
  var busy = false;

  function pump() {
    if (busy || queue.length === 0) {
      return;
    }
    busy = true;
    var item = queue.shift();
    var settled = false;
    function done(fn, arg) {
      if (settled) {
        return;
      }
      settled = true;
      busy = false;
      fn(arg);
      pump();
    }
    try {
      sendFn(item.dict, function() { done(item.resolve); }, function(e) { done(item.reject, e); });
    } catch (e) {
      done(item.reject, e);
    }
  }

  function send(dict) {
    return new Promise(function(resolve, reject) {
      queue.push({ dict: dict, resolve: resolve, reject: reject });
      pump();
    });
  }

  return { send: send };
}

module.exports = { createSender: createSender };
