// worktree watch app: start-up and the AppMessage inbox. Every phone message
// carries REQ_ID; one that is not the request being waited on is dropped
// here, and the rest go to the receiver whose request that is (comm.h),
// errors to its on_error.

#include <pebble.h>

#include "comm.h"
#include "home_window.h"
#include "proto.h"
#include "reqid.h"
#include "reqwait.h"
#include "strip.h"
#include "toast.h"

// What the message means for the request timeout (reqwait.h).
static uint32_t answer_bits(DictionaryIterator *iter) {
  uint32_t bits = 0;
  if (dict_find(iter, MESSAGE_KEY_ERR_CODE)) {
    bits |= ANSWER_ERROR;
  }
  if (dict_find(iter, MESSAGE_KEY_END_COUNT)) {
    bits |= ANSWER_END;
  }
  if (dict_find(iter, MESSAGE_KEY_DETAIL_TITLE)) {
    bits |= ANSWER_DETAIL;
  }
  if (dict_find(iter, MESSAGE_KEY_TOAST_TEXT)) {
    bits |= ANSWER_TOAST;
  }
  if (dict_find(iter, MESSAGE_KEY_HOME_ACT_UNREAD)) {
    bits |= ANSWER_HOME;
  }
  return bits;
}

static void inbox_received(DictionaryIterator *iter, void *context) {
  int32_t id;
  if (!comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) || !reqid_is_current((uint32_t)id)) {
    return;
  }
  const CommReceiver *r = comm_current_receiver();
  if (!r) {
    return;
  }
  comm_answered(answer_bits(iter));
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
  // The dropped message's REQ_ID is unknown; it was most likely the answer to
  // the request being waited on, which would otherwise wait forever.
  const CommReceiver *r = comm_current_receiver();
  if (r) {
    comm_answered(ANSWER_ERROR);
  }
  if (r && r->on_error) {
    r->on_error(ERR_HTTP, "Couldn't load that: too big");
  }
}

// Version 1.1.0 set the launcher's app glance to counts that went stale. A
// reload whose callback adds no slice removes whatever glance is installed.
static void clear_glance_cb(AppGlanceReloadSession *session, size_t limit, void *context) {}

static void init(void) {
  app_glance_reload(clear_glance_cb, NULL);
  // Swipes and taps drive every MenuLayer/ScrollLayer.
  app_touch_navigation_enable(true);
  comm_init();
  app_message_register_inbox_received(inbox_received);
  app_message_register_inbox_dropped(inbox_dropped);
  // 4096 holds the largest detail (title 255 + sub 160 + body 2400 + framing,
  // about 2.9 KB); a smaller message than the inbox is fine, a larger one is dropped.
  uint32_t inbox = app_message_inbox_size_maximum();
  app_message_open(inbox < 4096 ? inbox : 4096, 512);
  home_window_push();
}

static void deinit(void) {
  toast_deinit();
  home_window_destroy();
  strip_deinit();
}

int main(void) {
  init();
  app_event_loop();
  deinit();
  return 0;
}
