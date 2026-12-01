// worktree connectivity spike: the watch side.
//
// The phone (src/pkjs/index.js) runs a series of probes against the
// worktree server and sends one LINE per result. This file only shows them:
// a header with the unread count once the ping works, and a scrolling log.
//
//   Select       run the probes again
//   Hold Select  forget the saved token, then run again (tests login)
//   Up / Down    scroll

#include <pebble.h>

#define HEADER_H 44
#define LOG_SIZE 3072
#define CMD_RUN 1
#define CMD_FORGET 2

enum { STATE_WAITING = 0, STATE_RUNNING = 1, STATE_DONE = 2 };

static Window *s_window;
static TextLayer *s_title;
static TextLayer *s_subtitle;
static ScrollLayer *s_scroll;
static TextLayer *s_log_layer;

static char s_log[LOG_SIZE];
static char s_subtitle_buf[48];
static int s_state = STATE_WAITING;
static int s_unread = -1;

static void update_subtitle(void) {
  const char *state = s_state == STATE_RUNNING ? "running…"
                    : s_state == STATE_DONE    ? "Select: rerun"
                                               : "waiting for phone";
  if (s_unread >= 0) {
    snprintf(s_subtitle_buf, sizeof(s_subtitle_buf), "%d unread · %s", s_unread, state);
  } else {
    snprintf(s_subtitle_buf, sizeof(s_subtitle_buf), "%s", state);
  }
  text_layer_set_text(s_subtitle, s_subtitle_buf);
}

// Resize the log to its text and keep the newest line in view.
static void relayout_log(void) {
  GRect bounds = layer_get_bounds(scroll_layer_get_layer(s_scroll));
  GSize size = graphics_text_layout_get_content_size(
      s_log, fonts_get_system_font(FONT_KEY_GOTHIC_18),
      GRect(0, 0, bounds.size.w - 8, 10000), GTextOverflowModeWordWrap, GTextAlignmentLeft);
  int h = size.h + 8;
  layer_set_frame(text_layer_get_layer(s_log_layer), GRect(4, 0, bounds.size.w - 8, h));
  scroll_layer_set_content_size(s_scroll, GSize(bounds.size.w, h));
  int offset = h > bounds.size.h ? bounds.size.h - h : 0;
  scroll_layer_set_content_offset(s_scroll, GPoint(0, offset), false);
}

static void append_line(const char *line) {
  size_t len = strlen(s_log);
  size_t add = strlen(line) + 1;
  if (add >= LOG_SIZE / 2) {
    return;
  }
  if (len + add >= LOG_SIZE) {
    // Drop the oldest half, at a line boundary.
    char *cut = strchr(s_log + len / 2, '\n');
    size_t from = cut ? (size_t)(cut - s_log) + 1 : len / 2;
    memmove(s_log, s_log + from, len - from + 1);
    len = strlen(s_log);
  }
  memcpy(s_log + len, line, add - 1);
  s_log[len + add - 1] = '\n';
  s_log[len + add] = '\0';
  text_layer_set_text(s_log_layer, s_log);
  relayout_log();
}

static void send_cmd(int cmd) {
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    append_line("! phone busy, try again");
    return;
  }
  dict_write_int32(out, MESSAGE_KEY_CMD, cmd);
  app_message_outbox_send();
}

static void select_click(ClickRecognizerRef rec, void *ctx) {
  if (s_state != STATE_RUNNING) {
    send_cmd(CMD_RUN);
  }
}

static void select_long_click(ClickRecognizerRef rec, void *ctx) {
  if (s_state != STATE_RUNNING) {
    vibes_short_pulse();
    send_cmd(CMD_FORGET);
  }
}

static void click_config(void *ctx) {
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, 700, select_long_click, NULL);
}

static void inbox_received(DictionaryIterator *iter, void *ctx) {
  Tuple *t;
  if ((t = dict_find(iter, MESSAGE_KEY_CLEAR))) {
    s_log[0] = '\0';
    text_layer_set_text(s_log_layer, s_log);
    relayout_log();
  }
  if ((t = dict_find(iter, MESSAGE_KEY_LINE))) {
    append_line(t->value->cstring);
  }
  if ((t = dict_find(iter, MESSAGE_KEY_UNREAD))) {
    s_unread = (int)t->value->int32;
  }
  if ((t = dict_find(iter, MESSAGE_KEY_STATE))) {
    int prev = s_state;
    s_state = (int)t->value->int32;
    if (prev == STATE_RUNNING && s_state == STATE_DONE) {
      vibes_short_pulse();
    }
  }
  update_subtitle();
}

static void inbox_dropped(AppMessageResult reason, void *ctx) {
  static char buf[40];
  snprintf(buf, sizeof(buf), "! message dropped (%d)", (int)reason);
  append_line(buf);
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);

  s_title = text_layer_create(GRect(0, 0, bounds.size.w, 24));
  text_layer_set_text(s_title, "worktree spike");
  text_layer_set_font(s_title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD));
  text_layer_set_text_alignment(s_title, GTextAlignmentCenter);
  text_layer_set_background_color(s_title, GColorOxfordBlue);
  text_layer_set_text_color(s_title, GColorWhite);
  layer_add_child(root, text_layer_get_layer(s_title));

  s_subtitle = text_layer_create(GRect(0, 22, bounds.size.w, HEADER_H - 22));
  text_layer_set_font(s_subtitle, fonts_get_system_font(FONT_KEY_GOTHIC_14));
  text_layer_set_text_alignment(s_subtitle, GTextAlignmentCenter);
  text_layer_set_background_color(s_subtitle, GColorOxfordBlue);
  text_layer_set_text_color(s_subtitle, GColorPictonBlue);
  layer_add_child(root, text_layer_get_layer(s_subtitle));

  s_scroll = scroll_layer_create(GRect(0, HEADER_H, bounds.size.w, bounds.size.h - HEADER_H));
  scroll_layer_set_shadow_hidden(s_scroll, true);
  // Up/Down scroll; Select and long Select go to click_config.
  scroll_layer_set_click_config_onto_window(s_scroll, window);
  scroll_layer_set_callbacks(s_scroll, (ScrollLayerCallbacks){ .click_config_provider = click_config });

  s_log_layer = text_layer_create(GRect(4, 0, bounds.size.w - 8, 10));
  text_layer_set_font(s_log_layer, fonts_get_system_font(FONT_KEY_GOTHIC_18));
  text_layer_set_overflow_mode(s_log_layer, GTextOverflowModeWordWrap);
  scroll_layer_add_child(s_scroll, text_layer_get_layer(s_log_layer));
  layer_add_child(root, scroll_layer_get_layer(s_scroll));

  strcpy(s_log, "Waiting for the phone…\n");
  text_layer_set_text(s_log_layer, s_log);
  relayout_log();
  update_subtitle();
}

static void window_unload(Window *window) {
  text_layer_destroy(s_log_layer);
  scroll_layer_destroy(s_scroll);
  text_layer_destroy(s_subtitle);
  text_layer_destroy(s_title);
}

int main(void) {
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){ .load = window_load, .unload = window_unload });
  app_message_register_inbox_received(inbox_received);
  app_message_register_inbox_dropped(inbox_dropped);
  app_message_open(512, 64);
  window_stack_push(s_window, true);
  app_event_loop();
  window_destroy(s_window);
}
