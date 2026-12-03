#include "list_window.h"

#include "comm.h"
#include "detail_window.h"
#include "filters_store.h"
#include "home_window.h"
#include "list_menu.h"
#include "proto.h"
#include "reqid.h"
#include "rowstore.h"
#include "status_layer.h"
#include "toast.h"
#include "watch_time.h"

#define HEADER_H MENU_CELL_BASIC_HEADER_HEIGHT
#define ROW_H 44
#define PAD 4
#define DOT_R 3
#define TEXT_X 14  // past the unread dot
#define HEADER_MAX 96
#define ROW_TITLE_MAX 256  // a row title's byte cap (255) and its NUL
#define NOTE_MAX 256  // a status text's cap (255) and its NUL
#define REPEAT_MS 100
#define LONG_MS 500

#define NOTE_FULL "Showing the newest 100"
#define EMPTY_UNREAD "Nothing unread"
#define EMPTY "Nothing here"

typedef struct {
  const CommReceiver *rx;  // RECEIVERS[kind]
  Window *window;
  MenuLayer *menu;
  StatusLayer *status;
  uint8_t kind;
  uint16_t resource_index;
  char header[HEADER_MAX];  // the filters header (not resource activity)
  char title[ROW_TITLE_MAX];  // a resource activity list's resource: its header
  uint16_t next_page;      // the page the next request asks for
  bool loading;            // a request is out
  bool more;               // the server has rows past the last loaded one
  bool appeared;           // appear has run once (load's own request)
  int32_t keep_row;        // the row to select again once reloaded; -1 none
  char note[NOTE_MAX];     // a failed next page: the last row says why
  bool restarted;          // reloaded for a later page's ERR_HTTP, no later page since
  uint32_t undo_seen;      // toast_undo_count() when the rows were last requested
} ListWin;

static ListWin s_lists[LIST_RESOURCE_ACTIVITY + 1];  // by LIST_*
static ListWin *s_rows_owner;                        // whose rows the rowstore holds

// Lists other than Activity and resource activity aren't filtered by the
// server, so their header and empty text don't claim filters.
static bool filtered(const ListWin *w) {
  return w->kind == LIST_ACTIVITY || w->kind == LIST_RESOURCE_ACTIVITY;
}

static const char *list_name(uint8_t kind) {
  switch (kind) {
    case LIST_ACTIVITY:
      return "Activity";
    case LIST_TASKS:
      return "Tasks";
    case LIST_RESOURCES:
      return "Resources";
    default:
      return "";
  }
}

static void update_header(ListWin *w) {
  if (w->kind == LIST_RESOURCE_ACTIVITY) {
    return;  // the resource's title
  }
  const char *labels[HOME_TYPES_MAX];
  uint8_t n = home_window_type_count();
  for (uint8_t i = 0; i < n; i++) {
    labels[i] = home_window_type_label(i);
  }
  Filters f = filtered(w) ? filters_store_get() : (Filters){0, 0};
  filters_header(list_name(w->kind), f, labels, n, w->header, sizeof(w->header));
}

// The rows the menu shows: the loaded ones, then one extra row for "Showing
// the newest 100", a page on its way ("Loading…") or a page that failed.
static bool has_extra_row(const ListWin *w) {
  return rowstore_count() > 0 &&
         (rowstore_full() || (w->loading && w->next_page > 0) || w->note[0]);
}

static const char *extra_row_text(const ListWin *w) {
  if (rowstore_full()) {
    return NOTE_FULL;
  }
  return w->note[0] ? w->note : STATUS_LOADING;
}

// The status line covers the list (below its header) while it has no rows.
static void show_status(ListWin *w, const char *text) {
  if (!w->status) {
    return;
  }
  GRect b = layer_get_bounds(window_get_root_layer(w->window));
  status_layer_set_frame(w->status, GRect(0, HEADER_H, b.size.w, b.size.h - HEADER_H));
  status_layer_set_text(w->status, text);
}

static void reload_menu(ListWin *w) {
  if (w->menu) {
    menu_layer_reload_data(w->menu);
  }
}

static void request_page(ListWin *w) {
  w->loading = true;
  w->note[0] = '\0';
  comm_request_list(w->rx, w->kind, filters_store_get(), w->next_page, w->resource_index);
}

// Starts again from page 0: the rows go now, so the old list's late rows
// can't mix with the new one's (comm makes them stale too).
static void load_first_page(ListWin *w) {
  w->undo_seen = toast_undo_count();
  rowstore_reset();
  s_rows_owner = w;
  if (w->menu && w->keep_row < 0) {
    menu_layer_set_selected_index(w->menu, MenuIndex(0, 0), MenuRowAlignTop, false);
  }
  w->next_page = 0;
  w->more = false;
  update_header(w);
  show_status(w, STATUS_LOADING);
  reload_menu(w);
  request_page(w);
}

static void maybe_load_more(ListWin *w, uint16_t row) {
  if (w->more && !w->loading && !w->note[0] && !rowstore_full() &&
      row + 1 >= rowstore_count()) {
    request_page(w);
    reload_menu(w);
  }
}

// ---------- phone messages ----------

static void on_row(ListWin *w, DictionaryIterator *iter, int32_t index) {
  int32_t ts = 0, flags = 0;
  comm_find_int(iter, MESSAGE_KEY_ROW_TS, &ts);
  comm_find_int(iter, MESSAGE_KEY_ROW_FLAGS, &flags);
  if (index < 0 || !rowstore_set((uint16_t)index, comm_find_str(iter, MESSAGE_KEY_ROW_TITLE),
                                 comm_find_str(iter, MESSAGE_KEY_ROW_SUB), ts, (uint32_t)flags)) {
    return;
  }
  if (w->next_page == 0) {
    show_status(w, NULL);  // the first page's rows replace "Loading…"
  }
  reload_menu(w);
  if (w->keep_row >= 0 && index == w->keep_row && w->menu) {
    menu_layer_set_selected_index(w->menu, MenuIndex(0, index), MenuRowAlignCenter, false);
    w->keep_row = -1;
  }
}

static void on_end(ListWin *w, DictionaryIterator *iter) {
  int32_t more = 0;
  comm_find_int(iter, MESSAGE_KEY_END_MORE, &more);
  w->loading = false;
  w->more = more && !rowstore_full();
  if (w->next_page > 0) {
    w->restarted = false;
  }
  w->next_page++;
  w->keep_row = -1;
  if (rowstore_count() == 0) {
    bool unread = filtered(w) && (filters_store_get().bits & FB_UNREAD_ONLY);
    show_status(w, unread ? EMPTY_UNREAD : EMPTY);
  }
  reload_menu(w);
  if (w->menu) {
    maybe_load_more(w, menu_layer_get_selected_index(w->menu).row);
  }
}

static void handle_message(ListWin *w, DictionaryIterator *iter) {
  int32_t id, v;
  if (!comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) || !list_accepts((uint32_t)id) ||
      s_rows_owner != w) {
    return;
  }
  if (comm_find_int(iter, MESSAGE_KEY_ROW_INDEX, &v)) {
    on_row(w, iter, v);
  } else if (comm_find_int(iter, MESSAGE_KEY_END_COUNT, &v)) {
    on_end(w, iter);
  }
}

static void handle_error(ListWin *w, int32_t code, const char *text) {
  w->loading = false;
  w->keep_row = -1;
  if (code == ERR_HTTP && w->next_page > 0 && s_rows_owner == w && !w->restarted) {
    // A later page the phone can't continue (PKJS restarted and forgot the
    // rows): start the list again, once; a second refusal shows on the last
    // row instead, so a page the server keeps refusing can't loop.
    w->restarted = true;
    load_first_page(w);
    return;
  }
  if (rowstore_count() == 0 || s_rows_owner != w) {
    show_status(w, status_error_text(code, text));
  } else {
    // A later page couldn't reach the server: say so on the last row;
    // selecting it retries.
    snprintf(w->note, sizeof(w->note), "%s", status_error_text(code, text));
  }
  reload_menu(w);
}

// A CommReceiver carries no context, so each list kind has its own pair.
#define LIST_RECEIVER(k)                                                    \
  static void on_message_##k(DictionaryIterator *iter) {                    \
    handle_message(&s_lists[k], iter);                                      \
  }                                                                         \
  static void on_error_##k(int32_t code, const char *text) {                \
    handle_error(&s_lists[k], code, text);                                  \
  }

LIST_RECEIVER(LIST_ACTIVITY)
LIST_RECEIVER(LIST_TASKS)
LIST_RECEIVER(LIST_RESOURCES)
LIST_RECEIVER(LIST_RESOURCE_ACTIVITY)

static const CommReceiver RECEIVERS[ARRAY_LENGTH(s_lists)] = {
    [LIST_ACTIVITY] = {on_message_LIST_ACTIVITY, on_error_LIST_ACTIVITY},
    [LIST_TASKS] = {on_message_LIST_TASKS, on_error_LIST_TASKS},
    [LIST_RESOURCES] = {on_message_LIST_RESOURCES, on_error_LIST_RESOURCES},
    [LIST_RESOURCE_ACTIVITY] = {on_message_LIST_RESOURCE_ACTIVITY,
                                on_error_LIST_RESOURCE_ACTIVITY},
};

// An undo's answer arrived while this list is on top: reload page 0, keeping
// the selected row.
static void toast_refresh(void *context) {
  ListWin *w = context;
  if (s_rows_owner != w || !w->window) {
    return;
  }
  w->keep_row = w->menu ? menu_layer_get_selected_index(w->menu).row : -1;
  load_first_page(w);
}

// ---------- action menu ----------

static void menu_filters(void *context) {
  load_first_page(context);
}

static void menu_top(void *context) {
  ListWin *w = context;
  if (w->menu) {
    menu_layer_set_selected_index(w->menu, MenuIndex(0, 0), MenuRowAlignTop, true);
  }
}

static const ListMenuCallbacks MENU_CALLBACKS = {
    .on_filters = menu_filters,
    .on_top = menu_top,
    .on_refresh = menu_filters,
};

// ---------- menu layer ----------

static uint16_t num_rows(MenuLayer *menu, uint16_t section, void *context) {
  ListWin *w = context;
  if (s_rows_owner != w) {
    return 0;
  }
  return rowstore_count() + (has_extra_row(w) ? 1 : 0);
}

static int16_t header_height(MenuLayer *menu, uint16_t section, void *context) {
  return HEADER_H;
}

static int16_t cell_height(MenuLayer *menu, MenuIndex *index, void *context) {
  return ROW_H;
}

static void draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *context) {
  ListWin *w = context;
  menu_cell_basic_header_draw(ctx, cell,
                              w->kind == LIST_RESOURCE_ACTIVITY ? w->title : w->header);
}

static void draw_row(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  ListWin *w = context;
  GRect b = layer_get_bounds(cell);
  GColor fg = menu_cell_layer_is_highlighted(cell) ? GColorWhite : GColorBlack;
  graphics_context_set_text_color(ctx, fg);
  graphics_context_set_fill_color(ctx, fg);
  GRect text = GRect(TEXT_X, 0, b.size.w - TEXT_X - PAD, b.size.h);

  const Row *row = rowstore_get(index->row);
  if (!row) {
    // The extra last row (or a gap a lost message left).
    const char *s = index->row >= rowstore_count() ? extra_row_text(w) : "";
    graphics_draw_text(ctx, s, fonts_get_system_font(FONT_KEY_GOTHIC_18), text,
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    return;
  }
  bool unread = row->flags & RF_UNREAD;
  if (unread) {
    graphics_fill_circle(ctx, GPoint(TEXT_X / 2, 12), DOT_R);
  }
  GRect title = GRect(text.origin.x, -2, text.size.w, 22);
  graphics_draw_text(ctx, row->title,
                     fonts_get_system_font(unread ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_18),
                     title, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  char age[16];
  char sub[200];
  watch_reltime(row->ts, age, sizeof(age));
  if (row->sub[0] && age[0]) {
    snprintf(sub, sizeof(sub), "%s \xC2\xB7 %s", row->sub, age);
  } else {
    snprintf(sub, sizeof(sub), "%s", row->sub[0] ? row->sub : age);
  }
  GRect sub_box = GRect(text.origin.x, 20, text.size.w, 20);
  graphics_draw_text(ctx, sub, fonts_get_system_font(FONT_KEY_GOTHIC_14), sub_box,
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static void selection_changed(MenuLayer *menu, MenuIndex new_index, MenuIndex old_index,
                              void *context) {
  maybe_load_more(context, new_index.row);
}

// ---------- buttons ----------

static void move(ListWin *w, bool up) {
  if (w->menu) {
    menu_layer_set_selected_next(w->menu, up, MenuRowAlignCenter, true);
  }
}

static void up_click(ClickRecognizerRef rec, void *context) {
  move(context, true);
}

static void down_click(ClickRecognizerRef rec, void *context) {
  move(context, false);
}

static void double_up_click(ClickRecognizerRef rec, void *context) {
  toast_double_click_up();
}

// Mark this list read arrives with its confirmation later; for now it only
// answers with a vibe.
static void double_down_click(ClickRecognizerRef rec, void *context) {
  vibes_short_pulse();
}

static void select_click(ClickRecognizerRef rec, void *context) {
  ListWin *w = context;
  if (!w->menu || s_rows_owner != w) {
    return;
  }
  uint16_t i = menu_layer_get_selected_index(w->menu).row;
  if (i >= rowstore_count()) {
    if (w->note[0]) {  // a failed page: try it again
      request_page(w);
      reload_menu(w);
    }
    return;
  }
  const Row *row = rowstore_get(i);
  if (!row) {
    return;
  }
  if (w->kind == LIST_RESOURCES) {
    list_window_push(LIST_RESOURCE_ACTIVITY, i, row->title);
  } else {
    detail_window_push(w->kind, i, row->ts);
  }
}

static void select_long_click(ClickRecognizerRef rec, void *context) {
  ListWin *w = context;
  list_menu_open(&MENU_CALLBACKS, w, filtered(w));
}

static void click_config(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, REPEAT_MS, up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, REPEAT_MS, down_click);
  window_multi_click_subscribe(BUTTON_ID_UP, 2, 2, 0, true, double_up_click);
  window_multi_click_subscribe(BUTTON_ID_DOWN, 2, 2, 0, true, double_down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, LONG_MS, select_long_click, NULL);
}

// ---------- window ----------

static ListWin *list_of(Window *window) {
  return window_get_user_data(window);
}

static void window_load(Window *window) {
  ListWin *w = list_of(window);
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);

  w->menu = menu_layer_create(bounds);
  if (w->menu) {
    menu_layer_set_callbacks(w->menu, w, (MenuLayerCallbacks){
                                             .get_num_rows = num_rows,
                                             .get_header_height = header_height,
                                             .get_cell_height = cell_height,
                                             .draw_header = draw_header,
                                             .draw_row = draw_row,
                                             .selection_changed = selection_changed,
                                         });
    menu_layer_set_highlight_colors(w->menu, GColorCobaltBlue, GColorWhite);
    layer_add_child(root, menu_layer_get_layer(w->menu));
  }
  // The window's own click config, not the menu's: Up/Down repeat and
  // double-click (see docs/reverse-engineering/pebble-platform.md).
  window_set_click_config_provider_with_context(window, click_config, w);
  w->status = status_layer_create(bounds);
  if (w->status) {
    layer_add_child(root, status_layer_get_layer(w->status));
  }
  w->appeared = false;
  w->restarted = false;
  w->keep_row = -1;
  load_first_page(w);
}

// Back on screen over rows another list loaded since (Resources, after a
// resource's activity): load again, keeping the selected row. An ActionMenu
// closing changes nothing, so it reloads nothing.
static void window_appear(Window *window) {
  ListWin *w = list_of(window);
  toast_attach(window, toast_refresh, w);
  if (!w->appeared) {
    w->appeared = true;
    return;
  }
  // Back over rows an undo (answered while another window was on top) made
  // stale, or that another list replaced.
  if (s_rows_owner != w || w->undo_seen != toast_undo_count()) {
    w->keep_row = w->menu ? menu_layer_get_selected_index(w->menu).row : -1;
    load_first_page(w);
  }
}

static void window_unload(Window *window) {
  ListWin *w = list_of(window);
  comm_cancel(w->rx);
  toast_detach(window);
  if (s_rows_owner == w) {
    rowstore_reset();
    s_rows_owner = NULL;
  }
  status_layer_destroy(w->status);
  w->status = NULL;
  if (w->menu) {
    menu_layer_destroy(w->menu);
    w->menu = NULL;
  }
  window_destroy(window);
  w->window = NULL;
}

void list_window_push(uint8_t kind, uint16_t resource_index, const char *title) {
  if (kind < LIST_ACTIVITY || kind > LIST_RESOURCE_ACTIVITY) {
    return;
  }
  ListWin *w = &s_lists[kind];
  if (w->window) {
    return;  // already open
  }
  w->rx = &RECEIVERS[kind];
  w->kind = kind;
  w->resource_index = resource_index;
  snprintf(w->title, sizeof(w->title), "%s", title ? title : "");  // fits: titles are <= 255 bytes
  w->window = window_create();
  if (!w->window) {
    return;
  }
  window_set_user_data(w->window, w);
  window_set_window_handlers(w->window, (WindowHandlers){
                                            .load = window_load,
                                            .appear = window_appear,
                                            .unload = window_unload,
                                        });
  window_stack_push(w->window, true);
}
