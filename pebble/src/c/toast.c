#include "toast.h"

#include "comm.h"
#include "proto.h"
#include "status_layer.h"

#define TOAST_H 44
#define PAD 6
#define UNDO_MS 10000
#define PLAIN_MS 2000
#define TICK_MS 250
#define TEXT_MAX 256
#define BAR_W 70
#define BAR_MIN_W 20
#define BAR_H 8
#define DOT_R 4

static Layer *s_layer;
static Window *s_window;  // the window the layer is on
static ToastRefresh s_refresh;
static void *s_context;
static AppTimer *s_timer;
static uint32_t s_undo_count;
// The pending undo (10 s) and the plain toast (2 s) are separate: a plain
// toast shows over the undo offer and leaves it alone.
static bool s_pending;
static char s_undo_text[TEXT_MAX];
static char s_undo_action[TEXT_MAX];  // the menu label's text; empty falls back to s_undo_text
// Held while the undo's confirmation is open: the offer does not run out, and
// its bar stays where it was.
static bool s_held;
static int32_t s_held_left;
static time_t s_undo_s;
static uint16_t s_undo_ms;
static bool s_plain;
static char s_plain_text[TEXT_MAX];
static time_t s_plain_s;
static uint16_t s_plain_ms;

static int32_t since_ms(time_t start_s, uint16_t start_ms) {
  uint16_t ms;
  time_t s = time_ms(NULL, &ms);
  return (int32_t)((s - start_s) * 1000 + (int32_t)ms - (int32_t)start_ms);
}

static int32_t undo_left(void) {
  int32_t left = s_held ? s_held_left : UNDO_MS - since_ms(s_undo_s, s_undo_ms);
  return left < 0 ? 0 : left;
}

// "Hold ● for Undo": the dot is drawn (the fonts may lack the glyph).
static void draw_offer(GContext *ctx, GRect b) {
  graphics_draw_text(ctx, s_undo_text, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(PAD, -2, b.size.w - 2 * PAD, 22), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentLeft, NULL);
  GFont small = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  int16_t x = PAD;
  GSize hold = graphics_text_layout_get_content_size("Hold", small, GRect(0, 0, 100, 18),
                                                     GTextOverflowModeTrailingEllipsis,
                                                     GTextAlignmentLeft);
  graphics_draw_text(ctx, "Hold", small, GRect(x, 22, hold.w + 2, 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  x += hold.w + 6;
  graphics_fill_circle(ctx, GPoint(x + DOT_R, 22 + 10), DOT_R);
  x += 2 * DOT_R + 5;
  // The hint is measured and drawn whole; the countdown bar takes what is
  // left (at most BAR_W, at least BAR_MIN_W), since the toast is narrower than
  // the screen by the icon strip.
  GSize tail = graphics_text_layout_get_content_size("for Undo", small, GRect(0, 0, 100, 18),
                                                     GTextOverflowModeTrailingEllipsis,
                                                     GTextAlignmentLeft);
  graphics_draw_text(ctx, "for Undo", small, GRect(x, 22, tail.w + 2, 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  int16_t bar_x = x + tail.w + 2 + 4;
  int16_t bar_w = b.size.w - PAD - bar_x;
  if (bar_w > BAR_W) {
    bar_w = BAR_W;
  }
  if (bar_w < BAR_MIN_W) {
    bar_w = BAR_MIN_W;
  }
  int32_t left = undo_left();
  GRect bar = GRect(b.size.w - PAD - bar_w, 27, bar_w, BAR_H);
  graphics_draw_rect(ctx, bar);
  bar.size.w = (int16_t)((bar_w * left) / UNDO_MS);
  graphics_fill_rect(ctx, bar, 0, GCornerNone);
}

static void draw(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_context_set_stroke_color(ctx, GColorWhite);
  graphics_context_set_fill_color(ctx, GColorWhite);
  if (s_plain) {
    graphics_draw_text(ctx, s_plain_text, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                       GRect(PAD, 0, b.size.w - 2 * PAD, b.size.h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  } else if (s_pending) {
    draw_offer(ctx, b);
  }
}

static bool ensure_layer(void) {
  if (!s_layer) {
    s_layer = layer_create(GRect(0, 0, 0, TOAST_H));
    if (s_layer) {
      layer_set_update_proc(s_layer, draw);
      layer_set_hidden(s_layer, true);
    }
  }
  return s_layer != NULL;
}

static bool pending_open(void) {
  return s_pending && (s_held || since_ms(s_undo_s, s_undo_ms) < UNDO_MS);
}

// Expires what has run out; false when nothing is left to show.
static bool update_state(void) {
  if (s_plain && since_ms(s_plain_s, s_plain_ms) >= PLAIN_MS) {
    s_plain = false;
  }
  if (s_pending && !pending_open()) {
    s_pending = false;
  }
  return s_plain || s_pending;
}

static void tick(void *context) {
  s_timer = NULL;
  if (!s_layer) {
    return;
  }
  if (!update_state()) {
    layer_set_hidden(s_layer, true);
    return;
  }
  layer_mark_dirty(s_layer);
  s_timer = app_timer_register(TICK_MS, tick, NULL);
}

static void restart_ticks(void) {
  if (s_layer) {
    layer_set_hidden(s_layer, false);
    layer_mark_dirty(s_layer);
  }
  if (s_timer) {
    app_timer_cancel(s_timer);
  }
  s_timer = app_timer_register(TICK_MS, tick, NULL);
}

void toast_attach(Window *window, ToastRefresh refresh, void *context) {
  s_window = window;
  s_refresh = refresh;
  s_context = context;
  if (!ensure_layer()) {
    return;
  }
  // Re-added every time so it is the root's last child, drawn over the rest.
  // Every window that has a toast has the icon strip (strip.h): the bar spans
  // the content width, not the strip.
  layer_remove_from_parent(s_layer);
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);
  layer_set_frame(s_layer, GRect(0, b.size.h - TOAST_H, b.size.w - ACTION_BAR_WIDTH, TOAST_H));
  layer_add_child(root, s_layer);
}

void toast_detach(Window *window) {
  if (s_window != window) {
    return;
  }
  if (s_layer) {
    layer_remove_from_parent(s_layer);
  }
  s_window = NULL;
  s_refresh = NULL;
  s_context = NULL;
}

void toast_deinit(void) {
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  s_pending = false;
  s_plain = false;
  if (s_layer) {
    layer_remove_from_parent(s_layer);
    layer_destroy(s_layer);
    s_layer = NULL;
  }
  s_window = NULL;
}

static void show(const char *text, bool undoable, const char *action) {
  if (!ensure_layer()) {
    return;
  }
  if (undoable) {
    // A new mark replaces the pending undo (and what the plain toast hid).
    snprintf(s_undo_text, sizeof(s_undo_text), "%s", text ? text : "");
    snprintf(s_undo_action, sizeof(s_undo_action), "%s", action ? action : "");
    s_held_left = UNDO_MS;
    s_undo_s = time_ms(NULL, &s_undo_ms);
    s_pending = true;
    s_plain = false;
  } else {
    snprintf(s_plain_text, sizeof(s_plain_text), "%s", text ? text : "");
    s_plain_s = time_ms(NULL, &s_plain_ms);
    s_plain = true;
  }
  restart_ticks();
}

void toast_show(const char *text, bool undoable) {
  show(text, undoable, NULL);
}

void toast_show_answer(DictionaryIterator *iter, const char *text) {
  int32_t undo = 0;
  comm_find_int(iter, MESSAGE_KEY_TOAST_UNDO, &undo);
  show(text, undo != 0, comm_find_str(iter, MESSAGE_KEY_UNDO_ACTION));
}

void toast_undo_hold(bool held) {
  if (held == s_held) {
    return;
  }
  if (held) {
    if (!pending_open()) {
      return;  // nothing to hold
    }
    s_held_left = UNDO_MS - since_ms(s_undo_s, s_undo_ms);
    s_held = true;
    return;
  }
  s_held = false;
  if (s_pending) {
    // Cancelled (or answered): a full offer again, not what was left.
    s_undo_s = time_ms(NULL, &s_undo_ms);
    restart_ticks();
  }
}

void toast_undo_forget(void) {
  s_pending = false;
}

bool toast_undo_pending(void) {
  return pending_open();
}

void toast_undo_title(char *out, size_t n) {
  const char *prefix = "Undo: ";
  const char *what = s_undo_action[0] ? s_undo_action : s_undo_text;
  size_t room = n - 1 - strlen(prefix);
  size_t len = strlen(what);
  if (len > room) {
    len = room;
    while (len > 0 && ((uint8_t)what[len] & 0xC0) == 0x80) {
      len--;
    }
  }
  snprintf(out, n, "%s%.*s", prefix, (int)len, what);
}

// ---------- the undo request ----------

// Whatever the answer (done, refused, lost), the window on top shows state
// the undo may have changed, and its own request (if it had one) was
// displaced by the undo's: reload it. It skipped its own reload while the
// undo was waiting (toast_undo_waiting), and the windows under it reload on
// appear (toast_undo_now counted the undo).
static void undone(void) {
  if (s_refresh) {
    s_refresh(s_context);
  }
}

static void on_message(DictionaryIterator *iter) {
  const char *text = comm_find_str(iter, MESSAGE_KEY_TOAST_TEXT);
  if (!text) {
    return;
  }
  // The server used the undo up (or had none).
  s_pending = false;
  toast_show(text, false);
  undone();
}

// An unreachable server keeps the undo: the offer stays for another try.
static void on_error(int32_t code, const char *text) {
  toast_show(status_error_text(code, text), false);
  undone();
}

static const CommReceiver RECEIVER = {on_message, on_error};

void toast_undo_now(void) {
  if (s_held) {
    // The check sent the undo: the confirmation's release on unload must not
    // bring a full offer back while it is in flight. Resume what was left.
    uint16_t ms;
    time_t now = time_ms(NULL, &ms);
    int32_t start = (int32_t)ms - (UNDO_MS - s_held_left);
    s_undo_s = now + (start >= 0 ? start / 1000 : -((999 - start) / 1000));
    s_undo_ms = (uint16_t)(start - (int32_t)(s_undo_s - now) * 1000);
    s_held = false;
  }
  // Counted once, when sent: windows beneath reload when they appear, even
  // if the answer is lost.
  s_undo_count++;
  comm_request_undo(&RECEIVER);
}

bool toast_undo_waiting(void) {
  return comm_waiting(&RECEIVER);
}

void toast_clear(void) {
  s_pending = false;
  s_held = false;
  s_plain = false;
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  if (s_layer) {
    layer_set_hidden(s_layer, true);
  }
}

uint32_t toast_undo_count(void) {
  return s_undo_count;
}

void toast_note_change(void) {
  s_undo_count++;
}
