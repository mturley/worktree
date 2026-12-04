#include "markall_window.h"

#include <stdlib.h>
#include <string.h>

#include "comm.h"
#include "filters_store.h"
#include "proto.h"
#include "row_draw.h"
#include "status_layer.h"
#include "toast.h"

#define ROWS_MAX 20  // the server previews the first 20
#define REPEAT_MS 100
#define HEADER_TITLE_H 30
#define TITLE_MAX_H 60  // two lines of Gothic 24 bold
#define SUMMARY_MAX_H 44  // two lines of Gothic 18
#define NOTE_PAD 8
#define TEXT_PAD 6
#define TEXT_MAX 256
#define NOTES_MAX 3

static struct {
  Window *window;
  MenuLayer *menu;
  ActionBarLayer *bar;
  GBitmap *check;
  StatusLayer *status;
  bool undo;        // undoing the newest mark, not marking all read
  uint8_t list_kind;
  int32_t index;
  bool ready;       // the whole preview arrived: Select confirms
  bool confirming;  // the confirm is out
  char title[64];   // "Mark N read?", or the undo's question
  char summary[TEXT_MAX];
  char notes[NOTES_MAX][48];  // "and N more", "Filters keep N unread.", Slack's line
  uint8_t n_notes;
  Row rows[ROWS_MAX];
  uint16_t n_rows;
} s_m;

// ---------- rows ----------

static char *copy(const char *s) {
  size_t n = strlen(s ? s : "") + 1;
  char *p = malloc(n);
  if (p) {
    memcpy(p, s ? s : "", n);
  }
  return p;
}

static void free_rows(void) {
  for (uint16_t i = 0; i < ROWS_MAX; i++) {
    free(s_m.rows[i].title);
    free(s_m.rows[i].sub);
  }
  memset(s_m.rows, 0, sizeof(s_m.rows));
  s_m.n_rows = 0;
}

static void set_row(int32_t index, DictionaryIterator *iter) {
  if (index < 0 || index >= ROWS_MAX) {
    return;
  }
  char *t = copy(comm_find_str(iter, MESSAGE_KEY_ROW_TITLE));
  char *s = copy(comm_find_str(iter, MESSAGE_KEY_ROW_SUB));
  if (!t || !s) {
    free(t);
    free(s);
    return;
  }
  Row *r = &s_m.rows[index];
  free(r->title);
  free(r->sub);
  int32_t ts = 0, flags = 0;
  comm_find_int(iter, MESSAGE_KEY_ROW_TS, &ts);
  comm_find_int(iter, MESSAGE_KEY_ROW_FLAGS, &flags);
  *r = (Row){.title = t, .sub = s, .ts = ts, .flags = (uint32_t)flags};
  if (index >= s_m.n_rows) {
    s_m.n_rows = (uint16_t)(index + 1);
  }
}

// ---------- view ----------

static int16_t text_width(void) {
  if (!s_m.window) {
    return 0;
  }
  return layer_get_bounds(window_get_root_layer(s_m.window)).size.w - ACTION_BAR_WIDTH -
         2 * TEXT_PAD;
}

static int16_t text_height(const char *text, const char *font_key, int16_t max_h) {
  GSize size = graphics_text_layout_get_content_size(
      text, fonts_get_system_font(font_key), GRect(0, 0, text_width(), max_h),
      GTextOverflowModeWordWrap, GTextAlignmentLeft);
  return size.h;
}

static void reload(void) {
  if (s_m.menu) {
    menu_layer_reload_data(s_m.menu);
  }
}

static void show_status(const char *text) {
  if (s_m.status) {
    status_layer_set_text(s_m.status, text);
  }
}

static void set_check(bool shown) {
  if (!s_m.bar) {
    return;
  }
  if (shown && s_m.check) {
    action_bar_layer_set_icon_animated(s_m.bar, BUTTON_ID_SELECT, s_m.check, true);
  } else {
    action_bar_layer_clear_icon(s_m.bar, BUTTON_ID_SELECT);
  }
}

// The rows, then one row per note.
static uint16_t num_rows(MenuLayer *menu, uint16_t section, void *context) {
  return s_m.ready ? s_m.n_rows + s_m.n_notes : 0;
}

// An undo's question can take two lines; "Mark N read?" keeps one.
static int16_t title_height(void) {
  int16_t h = text_height(s_m.title, FONT_KEY_GOTHIC_24_BOLD, TITLE_MAX_H);
  return h > HEADER_TITLE_H ? h : HEADER_TITLE_H;
}

static int16_t header_height(MenuLayer *menu, uint16_t section, void *context) {
  if (!s_m.ready) {
    return 0;
  }
  return title_height() + text_height(s_m.summary, FONT_KEY_GOTHIC_18, SUMMARY_MAX_H) + 6;
}

static int16_t cell_height(MenuLayer *menu, MenuIndex *index, void *context) {
  if (index->row < s_m.n_rows) {
    return ROW_DRAW_H;
  }
  const char *note = s_m.notes[index->row - s_m.n_rows];
  return text_height(note, FONT_KEY_GOTHIC_18, 2 * SUMMARY_MAX_H) + NOTE_PAD;
}

static void draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *context) {
  GRect b = layer_get_bounds(cell);
  int16_t w = b.size.w - 2 * TEXT_PAD;
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, s_m.title, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                     GRect(TEXT_PAD, -2, w, title_height()), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, s_m.summary, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(TEXT_PAD, title_height() - 4, w, SUMMARY_MAX_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_draw_line(ctx, GPoint(0, b.size.h - 1), GPoint(b.size.w, b.size.h - 1));
}

static void draw_row(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  if (index->row < s_m.n_rows) {
    if (s_m.rows[index->row].title) {
      row_draw(ctx, cell, &s_m.rows[index->row]);
    }
    return;
  }
  GRect b = layer_get_bounds(cell);
  graphics_context_set_text_color(
      ctx, menu_cell_layer_is_highlighted(cell) ? GColorWhite : GColorBlack);
  graphics_draw_text(ctx, s_m.notes[index->row - s_m.n_rows],
                     fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(TEXT_PAD, 0, b.size.w - 2 * TEXT_PAD, b.size.h),
                     GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
}

// ---------- phone messages ----------

static void close_window(void) {
  if (s_m.window) {
    window_stack_remove(s_m.window, true);
  }
}

static void on_confirmation(DictionaryIterator *iter) {
  int32_t total = 0, more = 0, kept = 0, slack = 0;
  comm_find_int(iter, MESSAGE_KEY_CONFIRM_TOTAL, &total);
  comm_find_int(iter, MESSAGE_KEY_CONFIRM_MORE, &more);
  comm_find_int(iter, MESSAGE_KEY_CONFIRM_KEPT, &kept);
  comm_find_int(iter, MESSAGE_KEY_CONFIRM_SLACK, &slack);
  const char *summary = comm_find_str(iter, MESSAGE_KEY_CONFIRM_SUMMARY);
  const char *title = comm_find_str(iter, MESSAGE_KEY_CONFIRM_TITLE);
  if (title && title[0]) {
    snprintf(s_m.title, sizeof(s_m.title), "%s", title);
  } else if (s_m.undo) {
    snprintf(s_m.title, sizeof(s_m.title), "Undo?");
  } else {
    snprintf(s_m.title, sizeof(s_m.title), "Mark %ld read?", (long)total);
  }
  snprintf(s_m.summary, sizeof(s_m.summary), "%s", summary ? summary : "");
  s_m.n_notes = 0;
  if (more > 0) {
    snprintf(s_m.notes[s_m.n_notes++], sizeof(s_m.notes[0]), "and %ld more", (long)more);
  }
  if (kept > 0) {
    snprintf(s_m.notes[s_m.n_notes++], sizeof(s_m.notes[0]), "Filters keep %ld unread.",
             (long)kept);
  }
  if (slack > 0) {
    snprintf(s_m.notes[s_m.n_notes++], sizeof(s_m.notes[0]), "Slack messages stay unread.");
  }
  free_rows();
}

static void on_end(void) {
  s_m.ready = true;
  show_status(NULL);
  set_check(true);
  reload();
  if (s_m.menu) {
    menu_layer_set_selected_index(s_m.menu, MenuIndex(0, 0), MenuRowAlignTop, false);
  }
}

// A toast answers the preview when there is nothing to mark, and answers the
// confirm (CONFIRM_TOTAL is how many it marked). Either way the confirmation
// is done.
static void on_toast(DictionaryIterator *iter, const char *text) {
  int32_t marked;
  if (comm_find_int(iter, MESSAGE_KEY_CONFIRM_TOTAL, &marked) && marked > 0) {
    vibes_short_pulse();
  }
  if (s_m.undo) {
    // "Nothing to undo" / "Too late": the phone has no undo left, so the
    // offer must not come back when this window releases its hold.
    toast_undo_forget();
  }
  toast_show_answer(iter, text);
  close_window();
}

static void on_message(DictionaryIterator *iter) {
  if (!s_m.window) {
    return;
  }
  int32_t v;
  const char *toast = comm_find_str(iter, MESSAGE_KEY_TOAST_TEXT);
  if (toast) {
    on_toast(iter, toast);
  } else if (s_m.confirming || s_m.ready) {
    return;  // only the confirm's toast is expected now
  } else if (comm_find_int(iter, MESSAGE_KEY_CONFIRM_TOTAL, &v)) {
    on_confirmation(iter);
  } else if (comm_find_int(iter, MESSAGE_KEY_ROW_INDEX, &v)) {
    set_row(v, iter);
  } else if (comm_find_int(iter, MESSAGE_KEY_END_COUNT, &v)) {
    on_end();
  }
}

// A preview that failed says so in place of the confirmation (Back leaves);
// a confirm that failed is a toast, and Select tries again.
static void on_error(int32_t code, const char *text) {
  if (!s_m.window) {
    return;
  }
  const char *msg = status_error_text(code, text);
  if (!s_m.ready) {
    show_status(msg);
    return;
  }
  s_m.confirming = false;
  set_check(true);
  toast_show(msg, false);
}

static const CommReceiver RECEIVER = {on_message, on_error};

// ---------- buttons (the action bar's) ----------

static void up_click(ClickRecognizerRef rec, void *context) {
  if (s_m.menu) {
    menu_layer_set_selected_next(s_m.menu, true, MenuRowAlignCenter, true);
  }
}

static void down_click(ClickRecognizerRef rec, void *context) {
  if (s_m.menu) {
    menu_layer_set_selected_next(s_m.menu, false, MenuRowAlignCenter, true);
  }
}

static void select_click(ClickRecognizerRef rec, void *context) {
  if (!s_m.ready || s_m.confirming) {
    return;
  }
  s_m.confirming = true;
  if (s_m.undo) {
    // The undo's own request answers with its toast; this window is done.
    toast_undo_now();
    close_window();
    return;
  }
  set_check(false);  // shows the confirm is out
  // The windows beneath reload as they appear, even if Back leaves before
  // the answer (the mark may land all the same).
  toast_note_change();
  comm_request_confirm(&RECEIVER);
}

static void click_config(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, REPEAT_MS, up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, REPEAT_MS, down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
}

// ---------- window ----------

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);
  GRect content = GRect(0, 0, b.size.w - ACTION_BAR_WIDTH, b.size.h);

  s_m.menu = menu_layer_create(content);
  if (s_m.menu) {
    menu_layer_set_callbacks(s_m.menu, NULL, (MenuLayerCallbacks){
                                                 .get_num_rows = num_rows,
                                                 .get_header_height = header_height,
                                                 .get_cell_height = cell_height,
                                                 .draw_header = draw_header,
                                                 .draw_row = draw_row,
                                             });
    menu_layer_set_highlight_colors(s_m.menu, GColorCobaltBlue, GColorWhite);
    layer_add_child(root, menu_layer_get_layer(s_m.menu));
  }
  s_m.status = status_layer_create(content);
  if (s_m.status) {
    layer_add_child(root, status_layer_get_layer(s_m.status));
  }
  // A resource bitmap, not a font glyph: the watch fonts may lack a check.
  s_m.check = gbitmap_create_with_resource(RESOURCE_ID_IMAGE_CHECK);
  s_m.bar = action_bar_layer_create();
  if (s_m.bar) {
    action_bar_layer_set_click_config_provider(s_m.bar, click_config);
    action_bar_layer_add_to_window(s_m.bar, window);
  }
  show_status(STATUS_LOADING);
  if (!s_m.menu || !s_m.bar) {
    show_status(STATUS_FAILED);
    return;
  }
  if (s_m.undo) {
    comm_request_undo_preview(&RECEIVER);
  } else {
    comm_request_preview(&RECEIVER, s_m.list_kind, s_m.index, filters_store_get());
  }
}

static void window_appear(Window *window) {
  toast_attach(window, NULL, NULL);
}

static void window_unload(Window *window) {
  comm_cancel(&RECEIVER);
  if (s_m.undo) {
    toast_undo_hold(false);  // Back: the offer starts over; the check: it is answered
  }
  toast_detach(window);
  if (s_m.bar) {
    action_bar_layer_destroy(s_m.bar);
    s_m.bar = NULL;
  }
  if (s_m.check) {
    gbitmap_destroy(s_m.check);
    s_m.check = NULL;
  }
  status_layer_destroy(s_m.status);
  s_m.status = NULL;
  if (s_m.menu) {
    menu_layer_destroy(s_m.menu);
    s_m.menu = NULL;
  }
  free_rows();
  window_destroy(window);
  s_m.window = NULL;
}

static void push(bool undo, uint8_t list_kind, int32_t index) {
  if (s_m.window) {
    return;
  }
  s_m.undo = undo;
  s_m.list_kind = list_kind;
  s_m.index = index;
  s_m.ready = false;
  s_m.confirming = false;
  s_m.n_notes = 0;
  s_m.window = window_create();
  if (!s_m.window) {
    return;
  }
  if (undo) {
    toast_undo_hold(true);  // the 10 s offer must not lapse while this is read
  }
  window_set_window_handlers(s_m.window, (WindowHandlers){
                                             .load = window_load,
                                             .appear = window_appear,
                                             .unload = window_unload,
                                         });
  window_stack_push(s_m.window, true);
}

void markall_window_push(uint8_t list_kind, int32_t index) {
  push(false, list_kind, index);
}

void markall_window_push_undo(void) {
  push(true, 0, -1);
}
