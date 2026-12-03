// worktree watch app: start-up and the AppMessage inbox. Every phone message
// carries REQ_ID; one that is not the request being waited on is dropped
// here, and the rest go to the receiver the window on screen registered
// (comm_set_receiver), errors to its on_error.

#include <pebble.h>

#include "comm.h"
#include "home_window.h"
#include "reqid.h"

static void inbox_received(DictionaryIterator *iter, void *context) {
  int32_t id;
  if (!comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) || !reqid_is_current((uint32_t)id)) {
    return;
  }
  const CommReceiver *r = comm_receiver();
  if (!r) {
    return;
  }
  int32_t code;
  if (comm_find_int(iter, MESSAGE_KEY_ERR_CODE, &code)) {
    const char *text = comm_find_str(iter, MESSAGE_KEY_ERR_TEXT);
    if (r->on_error) {
      r->on_error(code, text ? text : "");
    }
    return;
  }
  if (r->on_message) {
    r->on_message(iter);
  }
}

static void inbox_dropped(AppMessageResult reason, void *context) {
  APP_LOG(APP_LOG_LEVEL_WARNING, "inbox dropped: %d", (int)reason);
}

static void init(void) {
  // Swipes and taps drive every MenuLayer/ScrollLayer.
  app_touch_navigation_enable(true);
  comm_init();
  app_message_register_inbox_received(inbox_received);
  app_message_register_inbox_dropped(inbox_dropped);
  app_message_open(2048, 512);
  home_window_push();
}

static void deinit(void) {
  home_window_destroy();
}

int main(void) {
  init();
  app_event_loop();
  deinit();
  return 0;
}
