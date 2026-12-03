#include "detail_window.h"

#include "comm.h"
#include "proto.h"
#include "rowstore.h"
#include "status_layer.h"
#include "watch_time.h"

#define PAD 6
#define TOAST_H 44
#define TOAST_MS 2000
#define REPEAT_MS 100
#define TITLE_MAX 256
#define SUB_MAX 160
#define BODY_MAX 2401
// Taller than the longest body (2400 bytes is ~120 lines of ~20 px).
#define TEXT_BOX_H 8000
#define KIND_MASK 0xff00

// One detail window at a time.
static struct {
  Window *window;
  ScrollLayer *scroll;
  TextLayer *title_layer;
  TextLayer *sub_layer;
  TextLayer *body_layer;
  StatusLayer *status;
  AppTimer *toast_timer;
  uint8_t list_kind;
  uint16_t index;
  int32_t ts;
  uint32_t flags;      // DETAIL_FLAGS: what Select may do
  bool loaded;         // the detail arrived
  bool acting;         // a mark is out
  char title[TITLE_MAX];
  char sub[SUB_MAX + 16];  // sub, " · ", age
  char body[BODY_MAX];
} s_d;

static char row_kind(uint32_t flags) {
  return (char)((flags & KIND_MASK) >> RF_KIND_SHIFT);
}

// ---------- status line and toast ----------

static GRect full_frame(void) {
  return layer_get_bounds(window_get_root_layer(s_d.window));
}

// Covers the whole window: loading and errors.
static void show_full(const char *text) {
  if (!s_d.status) {
    return;
  }
  status_layer_set_frame(s_d.status, full_frame());
  status_layer_set_text(s_d.status, text);
}

static void toast_done(void *context) {
  s_d.toast_timer = NULL;
  if (s_d.status) {
    status_layer_set_text(s_d.status, NULL);
  }
}

// A strip at the bottom for 2 s. (Task 6 replaces this with the toast layer.)
static void show_toast(const char *text) {
  if (!s_d.status) {
    return;
  }
  GRect b = full_frame();
  status_layer_set_frame(s_d.status, GRect(0, b.size.h - TOAST_H, b.size.w, TOAST_H));
  status_layer_set_text(s_d.status, text);
  if (s_d.toast_timer) {
    app_timer_cancel(s_d.toast_timer);
  }
  s_d.toast_timer = app_timer_register(TOAST_MS, toast_done, NULL);
}

// ---------- content ----------

static void copy_str(char *dst, size_t n, const char *src) {
  snprintf(dst, n, "%s", src ? src : "");
}

// Lays the three texts out one under the other and sizes the scroll content.
static void layout(void) {
  int16_t w = full_frame().size.w - 2 * PAD;
  int16_t y = PAD;
  TextLayer *layers[3] = {s_d.title_layer, s_d.sub_layer, s_d.body_layer};
  for (int i = 0; i < 3; i++) {
    text_layer_set_size(layers[i], GSize(w, TEXT_BOX_H));
    GSize size = text_layer_get_content_size(layers[i]);
    layer_set_frame(text_layer_get_layer(layers[i]), GRect(PAD, y, w, size.h + 4));
    y += size.h + (i == 2 ? 4 : 8);
  }
  scroll_layer_set_content_size(s_d.scroll, GSize(full_frame().size.w, y + PAD));
  scroll_layer_set_content_offset(s_d.scroll, GPoint(0, 0), false);
}

static void show_detail(DictionaryIterator *iter) {
  int32_t flags = 0;
  char age[16];
  comm_find_int(iter, MESSAGE_KEY_DETAIL_FLAGS, &flags);
  s_d.flags = (uint32_t)flags;
  copy_str(s_d.title, sizeof(s_d.title), comm_find_str(iter, MESSAGE_KEY_DETAIL_TITLE));
  copy_str(s_d.body, sizeof(s_d.body), comm_find_str(iter, MESSAGE_KEY_DETAIL_BODY));
  const char *sub = comm_find_str(iter, MESSAGE_KEY_DETAIL_SUB);
  watch_reltime(s_d.ts, age, sizeof(age));
  if (sub && sub[0] && age[0]) {
    snprintf(s_d.sub, sizeof(s_d.sub), "%s \xC2\xB7 %s", sub, age);
  } else {
    snprintf(s_d.sub, sizeof(s_d.sub), "%s", sub && sub[0] ? sub : age);
  }
  text_layer_set_text(s_d.title_layer, s_d.title);
  text_layer_set_text(s_d.sub_layer, s_d.sub);
  text_layer_set_text(s_d.body_layer, s_d.body);
  layout();
  s_d.loaded = true;
  show_full(NULL);
}

// ---------- phone messages ----------

static void on_message(DictionaryIterator *iter) {
  if (!s_d.window) {
    return;
  }
  const char *toast = comm_find_str(iter, MESSAGE_KEY_TOAST_TEXT);
  if (!toast) {
    if (comm_find_str(iter, MESSAGE_KEY_DETAIL_TITLE)) {
      show_detail(iter);
    }
    return;
  }
  // A mark's answer. Its flags (when it worked) go into the detail and into
  // the list's copy of the row, so the list shows the new unread dot.
  s_d.acting = false;
  int32_t flags;
  if (comm_find_int(iter, MESSAGE_KEY_DETAIL_FLAGS, &flags)) {
    s_d.flags = (uint32_t)flags;
    rowstore_set_flags(s_d.index, (uint32_t)flags);
  }
  show_toast(toast);
}

static void on_error(int32_t code, const char *text) {
  if (!s_d.window) {
    return;
  }
  s_d.acting = false;
  const char *msg = status_error_text(code, text);
  if (s_d.loaded && code != ERR_LOGGED_OUT && code != ERR_NOT_CONFIGURED) {
    show_toast(msg);
  } else {
    show_full(msg);
  }
}

static const CommReceiver RECEIVER = {on_message, on_error};

// ---------- buttons ----------

static void up_click(ClickRecognizerRef rec, void *context) {
  scroll_layer_scroll_up_click_handler(rec, s_d.scroll);
}

static void down_click(ClickRecognizerRef rec, void *context) {
  scroll_layer_scroll_down_click_handler(rec, s_d.scroll);
}

// Select on an event toggles read/unread. Slack rows and rows that cannot be
// marked answer with a double vibe; so does a mark already out.
static void select_click(ClickRecognizerRef rec, void *context) {
  if (!s_d.loaded || s_d.acting || !(s_d.flags & RF_CAN_MARK) || row_kind(s_d.flags) == 'S') {
    vibes_double_pulse();
    return;
  }
  uint8_t act = (s_d.flags & RF_UNREAD) ? ACT_READ : ACT_UNREAD;
  s_d.acting = true;
  if (!comm_request_action(&RECEIVER, s_d.list_kind, s_d.index, act)) {
    s_d.acting = false;
  }
}

// The window's own provider, not the scroll layer's, so later tasks can add
// double clicks beside the scrolling.
static void click_config(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, REPEAT_MS, up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, REPEAT_MS, down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
}

// ---------- window ----------

static TextLayer *add_text(GRect frame, const char *font_key) {
  TextLayer *t = text_layer_create(frame);
  if (t) {
    text_layer_set_font(t, fonts_get_system_font(font_key));
    text_layer_set_background_color(t, GColorClear);
    text_layer_set_text_color(t, GColorBlack);
    text_layer_set_overflow_mode(t, GTextOverflowModeWordWrap);
    scroll_layer_add_child(s_d.scroll, text_layer_get_layer(t));
  }
  return t;
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);
  s_d.scroll = scroll_layer_create(bounds);
  if (!s_d.scroll) {
    return;
  }
  s_d.title_layer = add_text(GRect(PAD, PAD, bounds.size.w - 2 * PAD, 24), FONT_KEY_GOTHIC_24_BOLD);
  s_d.sub_layer = add_text(GRect(PAD, 40, bounds.size.w - 2 * PAD, 18), FONT_KEY_GOTHIC_14);
  s_d.body_layer = add_text(GRect(PAD, 60, bounds.size.w - 2 * PAD, 18), FONT_KEY_GOTHIC_18);
  layer_add_child(root, scroll_layer_get_layer(s_d.scroll));
  window_set_click_config_provider(window, click_config);
  s_d.status = status_layer_create(bounds);
  if (s_d.status) {
    layer_add_child(root, status_layer_get_layer(s_d.status));
  }
  show_full(STATUS_LOADING);
  if (!s_d.title_layer || !s_d.sub_layer || !s_d.body_layer) {
    show_full(STATUS_FAILED);
    return;
  }
  comm_request_detail(&RECEIVER, s_d.list_kind, s_d.index);
}

static void window_unload(Window *window) {
  comm_cancel(&RECEIVER);
  if (s_d.toast_timer) {
    app_timer_cancel(s_d.toast_timer);
    s_d.toast_timer = NULL;
  }
  status_layer_destroy(s_d.status);
  s_d.status = NULL;
  TextLayer **layers[3] = {&s_d.title_layer, &s_d.sub_layer, &s_d.body_layer};
  for (int i = 0; i < 3; i++) {
    if (*layers[i]) {
      text_layer_destroy(*layers[i]);
      *layers[i] = NULL;
    }
  }
  if (s_d.scroll) {
    scroll_layer_destroy(s_d.scroll);
    s_d.scroll = NULL;
  }
  window_destroy(window);
  s_d.window = NULL;
}

void detail_window_push(uint8_t list_kind, uint16_t index, int32_t ts) {
  if (s_d.window) {
    return;
  }
  s_d.list_kind = list_kind;
  s_d.index = index;
  s_d.ts = ts;
  s_d.flags = 0;
  s_d.loaded = false;
  s_d.acting = false;
  s_d.window = window_create();
  if (!s_d.window) {
    return;
  }
  window_set_window_handlers(s_d.window, (WindowHandlers){
                                             .load = window_load,
                                             .unload = window_unload,
                                         });
  window_stack_push(s_d.window, true);
}
