#include "toast.h"

#include "comm.h"
#include "confirm_dialog.h"
#include "proto.h"
#include "status_layer.h"

#define TOAST_H 44
#define PAD 6
#define UNDO_MS 10000
#define PLAIN_MS 2000
#define TICK_MS 250
#define TEXT_MAX 256
#define BAR_W 70
#define BAR_H 8
// "▲▲ to undo". The glyphs may be missing from the watch fonts (unverified).
#define HINT "\xE2\x96\xB2\xE2\x96\xB2 to undo"

static Layer *s_layer;
static Window *s_window;  // the window the layer is on
static ToastRefresh s_refresh;
static void *s_context;
static AppTimer *s_timer;
static bool s_showing;
static bool s_undoable;
static bool s_pending;
static uint32_t s_undo_count;
static char s_text[TEXT_MAX];
static time_t s_start_s;
static uint16_t s_start_ms;

static int32_t elapsed_ms(void) {
  uint16_t ms;
  time_t s = time_ms(NULL, &ms);
  return (int32_t)((s - s_start_s) * 1000 + (int32_t)ms - (int32_t)s_start_ms);
}

static void draw(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_context_set_stroke_color(ctx, GColorWhite);
  graphics_context_set_fill_color(ctx, GColorWhite);
  if (!s_undoable) {
    graphics_draw_text(ctx, s_text, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                       GRect(PAD, 0, b.size.w - 2 * PAD, b.size.h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    return;
  }
  graphics_draw_text(ctx, s_text, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(PAD, -2, b.size.w - 2 * PAD, 22), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, HINT, fonts_get_system_font(FONT_KEY_GOTHIC_14),
                     GRect(PAD, 22, b.size.w - 2 * PAD - BAR_W - 4, 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  int32_t left = UNDO_MS - elapsed_ms();
  if (left < 0) {
    left = 0;
  }
  GRect bar = GRect(b.size.w - PAD - BAR_W, 27, BAR_W, BAR_H);
  graphics_draw_rect(ctx, bar);
  bar.size.w = (int16_t)((BAR_W * left) / UNDO_MS);
  graphics_fill_rect(ctx, bar, 0, GCornerNone);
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

static void hide(void) {
  s_showing = false;
  s_pending = false;
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  if (s_layer) {
    layer_set_hidden(s_layer, true);
  }
}

static void tick(void *context) {
  s_timer = NULL;
  if (!s_showing) {
    return;
  }
  if (elapsed_ms() >= (s_undoable ? UNDO_MS : PLAIN_MS)) {
    hide();
    return;
  }
  layer_mark_dirty(s_layer);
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
  layer_remove_from_parent(s_layer);
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);
  layer_set_frame(s_layer, GRect(0, b.size.h - TOAST_H, b.size.w, TOAST_H));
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
  hide();
  if (s_layer) {
    layer_remove_from_parent(s_layer);
    layer_destroy(s_layer);
    s_layer = NULL;
  }
  s_window = NULL;
}

void toast_show(const char *text, bool undoable) {
  snprintf(s_text, sizeof(s_text), "%s", text ? text : "");
  s_undoable = undoable;
  s_pending = undoable;
  s_start_s = time_ms(NULL, &s_start_ms);
  if (!ensure_layer()) {
    s_pending = false;
    return;
  }
  s_showing = true;
  layer_set_hidden(s_layer, false);
  layer_mark_dirty(s_layer);
  if (s_timer) {
    app_timer_cancel(s_timer);
  }
  s_timer = app_timer_register(TICK_MS, tick, NULL);
}

bool toast_undo_pending(void) {
  return s_pending && s_showing;
}

void toast_undo_title(char *out, size_t n, bool question) {
  const char *prefix = "Undo: ";
  size_t room = n - 1 - strlen(prefix) - (question ? 1 : 0);
  size_t len = strlen(s_text);
  if (len > room) {
    len = room;
    while (len > 0 && ((uint8_t)s_text[len] & 0xC0) == 0x80) {
      len--;
    }
  }
  snprintf(out, n, "%s%.*s%s", prefix, (int)len, s_text, question ? "?" : "");
}

// ---------- the undo request ----------

static void on_message(DictionaryIterator *iter) {
  const char *text = comm_find_str(iter, MESSAGE_KEY_TOAST_TEXT);
  int32_t undoable = 0;
  comm_find_int(iter, MESSAGE_KEY_TOAST_UNDO, &undoable);
  if (!text) {
    return;
  }
  toast_show(text, undoable != 0);
  s_undo_count++;
  if (s_refresh) {
    s_refresh(s_context);
  }
}

static void on_error(int32_t code, const char *text) {
  toast_show(status_error_text(code, text), false);
}

static const CommReceiver RECEIVER = {on_message, on_error};

void toast_undo_now(void) {
  comm_request_undo(&RECEIVER);
}

uint32_t toast_undo_count(void) {
  return s_undo_count;
}

void toast_double_click_up(void) {
  if (!toast_undo_pending()) {
    vibes_double_pulse();
    return;
  }
  static char question[TEXT_MAX + 16];
  toast_undo_title(question, sizeof(question), true);
  confirm_dialog_show(question, toast_undo_now);
}
