#include "list_window.h"

#include "comm.h"
#include "detail_window.h"
#include "filters_store.h"
#include "home_window.h"
#include "list_menu.h"
#include "proto.h"
#include "reqid.h"
#include "markall_window.h"
#include "row_draw.h"
#include "rowskip.h"
#include "rowstore.h"
#include "status_layer.h"
#include "strip.h"
#include "task_view.h"
#include "task_view_store.h"
#include "toast.h"

#define HEADER_H MENU_CELL_BASIC_HEADER_HEIGHT
#define BAR_H 18  // the settings bar under the list
#define BAR_MAX 96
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
  Layer *settings;          // the settings bar; NULL on Resources
  ActionBarLayer *bar;
  uint8_t kind;
  uint16_t resource_index;
  uint32_t resource_flags;  // an own list's resource or task: its row's flags
  bool acting;             // an open on desktop or switch cmux request is out
  char summary[BAR_MAX];    // the settings bar's text
  char title[ROW_TITLE_MAX];  // an own list's header: the resource's or task's title
  uint16_t next_page;      // the page the next request asks for
  bool loading;            // a request is out
  bool more;               // the server has rows past the last loaded one
  bool appeared;           // appear has run once (load's own request)
  int32_t keep_row;        // the row to select again once reloaded; -1 none
  char note[NOTE_MAX];     // a failed next page: the last row says why
  bool restarted;          // reloaded for a later page's ERR_HTTP, no later page since
  uint32_t undo_seen;      // toast_undo_count() when the rows were last requested
} ListWin;

static ListWin s_lists[LIST_TASK_ACTIVITY + 1];  // by LIST_* (LIST_CONFIRM's slot is unused)
static ListWin *s_rows_owner;                        // whose rows the rowstore holds

// A resource's or a task's own activity list: its header is that row's title
// and its actions can target that row itself (index -1).
static bool own_list(const ListWin *w) {
  return w->kind == LIST_RESOURCE_ACTIVITY || w->kind == LIST_TASK_ACTIVITY;
}

// Whether the list is one the activity filters apply to (the global and the
// own activity lists); the others' header and empty text don't claim filters.
static bool filtered(const ListWin *w) {
  return w->kind == LIST_ACTIVITY || own_list(w);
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

// Whether the list shows a settings bar: every list that is filtered or
// sorted, not Resources (no filters, fixed sort).
static bool has_bar(const ListWin *w) {
  return w->kind != LIST_RESOURCES;
}

// The bar's text: the activity filters, or the Tasks list's sort and view.
// Called wherever the filters or the task view may have changed.
static void update_bar(ListWin *w) {
  if (!has_bar(w)) {
    return;
  }
  if (w->kind == LIST_TASKS) {
    task_view_summary(task_view_store_get(), w->summary, sizeof(w->summary));
  } else {
    const char *labels[HOME_TYPES_MAX];
    uint8_t n = home_window_type_count();
    for (uint8_t i = 0; i < n; i++) {
      labels[i] = home_window_type_label(i);
    }
    filters_summary(filters_store_get(), labels, n, w->summary, sizeof(w->summary));
  }
  if (w->settings) {
    layer_mark_dirty(w->settings);
  }
}

static void draw_bar(Layer *layer, GContext *ctx) {
  ListWin *w = *(ListWin **)layer_get_data(layer);
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_draw_line(ctx, GPoint(0, 0), GPoint(b.size.w - 1, 0));
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, w->summary, fonts_get_system_font(FONT_KEY_GOTHIC_14),
                     GRect(4, 0, b.size.w - 8, b.size.h), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentLeft, NULL);
}

// The content area's height: the window's, less the bar's when it has one.
static int16_t content_h(const ListWin *w, GRect root) {
  return root.size.h - (has_bar(w) ? BAR_H : 0);
}

static char flags_kind(uint32_t flags) {
  return (char)((flags >> RF_KIND_SHIFT) & 0xff);
}

// ---------- heading rows ----------
// The Tasks list has heading rows ('H') that the selection never rests on.

static bool has_extra_row(const ListWin *w);

// Row i's kind letter for rowskip: a gap a lost message left reads as '?',
// the extra last row as 'X'. Returns the menu's row count.
static uint16_t row_kinds(const ListWin *w, char *kinds) {
  uint16_t n = rowstore_count();
  for (uint16_t i = 0; i < n; i++) {
    const Row *row = rowstore_get(i);
    kinds[i] = row ? flags_kind(row->flags) : '?';
  }
  if (has_extra_row(w)) {
    kinds[n++] = 'X';
  }
  return n;
}

// Moves the highlight off a heading, to the nearest row in direction prefer,
// else the other way. The menu has other ways to land on a heading (a reload
// that keeps the selected index, Jump to top, a row arriving under it).
static void avoid_heading(ListWin *w, int prefer) {
  if (!w->menu || s_rows_owner != w) {
    return;
  }
  char kinds[ROWSTORE_MAX + 1];
  uint16_t n = row_kinds(w, kinds);
  int sel = menu_layer_get_selected_index(w->menu).row;
  if (sel >= (int)n || kinds[sel] != ROW_KIND_HEADING) {
    return;
  }
  int to = rowskip_next(kinds, n, sel, prefer);
  if (to == sel) {
    to = rowskip_next(kinds, n, sel, -prefer);
  }
  if (to != sel) {
    menu_layer_set_selected_index(w->menu, MenuIndex(0, to), MenuRowAlignCenter, false);
  }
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
  // Between the header and the bar, never over the bar.
  status_layer_set_frame(w->status, GRect(0, HEADER_H, b.size.w - ACTION_BAR_WIDTH,
                                          content_h(w, b) - HEADER_H));
  status_layer_set_text(w->status, text);
}

static void reload_menu(ListWin *w) {
  if (w->menu) {
    menu_layer_reload_data(w->menu);
  }
}

static void request_page(ListWin *w) {
  w->loading = true;
  w->acting = false;  // this request displaces the action's, whose answer is dropped
  w->note[0] = '\0';
  comm_request_list(w->rx, w->kind, filters_store_get(), task_view_store_get(), w->next_page,
                    w->resource_index);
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
  update_bar(w);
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
  show_status(w, NULL);  // a row replaces "Loading…" or an empty text, on any page
  reload_menu(w);
  if (w->keep_row >= 0 && index == w->keep_row && w->menu) {
    menu_layer_set_selected_index(w->menu, MenuIndex(0, index), MenuRowAlignCenter, false);
    w->keep_row = -1;
  }
  avoid_heading(w, 1);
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
  if (rowstore_count() == 0 && w->more) {
    show_status(w, STATUS_LOADING);  // a page the filters emptied; more pages follow
  } else if (rowstore_count() == 0) {
    bool unread = filtered(w) && (filters_store_get().bits & FB_UNREAD_ONLY);
    show_status(w, unread ? EMPTY_UNREAD : EMPTY);
  }
  reload_menu(w);
  if (w->menu) {
    avoid_heading(w, 1);
    maybe_load_more(w, menu_layer_get_selected_index(w->menu).row);
  }
}

static void handle_message(ListWin *w, DictionaryIterator *iter) {
  int32_t id, v;
  if (!comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) || !list_accepts((uint32_t)id)) {
    return;
  }
  const char *toast = comm_find_str(iter, MESSAGE_KEY_TOAST_TEXT);
  if (toast) {
    // An open on desktop or switch cmux was answered: never undoable.
    w->acting = false;
    toast_show(toast, false);
    return;
  }
  if (s_rows_owner != w) {
    return;
  }
  if (comm_find_int(iter, MESSAGE_KEY_ROW_INDEX, &v)) {
    on_row(w, iter, v);
  } else if (comm_find_int(iter, MESSAGE_KEY_END_COUNT, &v)) {
    on_end(w, iter);
  }
}

static void handle_error(ListWin *w, int32_t code, const char *text) {
  if (w->acting) {
    // The action failed; the rows are as they were.
    w->acting = false;
    toast_show(status_error_text(code, text), false);
    return;
  }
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
LIST_RECEIVER(LIST_TASK_ACTIVITY)

static const CommReceiver RECEIVERS[ARRAY_LENGTH(s_lists)] = {
    [LIST_ACTIVITY] = {on_message_LIST_ACTIVITY, on_error_LIST_ACTIVITY},
    [LIST_TASKS] = {on_message_LIST_TASKS, on_error_LIST_TASKS},
    [LIST_RESOURCES] = {on_message_LIST_RESOURCES, on_error_LIST_RESOURCES},
    [LIST_RESOURCE_ACTIVITY] = {on_message_LIST_RESOURCE_ACTIVITY,
                                on_error_LIST_RESOURCE_ACTIVITY},
    [LIST_TASK_ACTIVITY] = {on_message_LIST_TASK_ACTIVITY, on_error_LIST_TASK_ACTIVITY},
};

// An undo's answer arrived while this list is on top: reload page 0, keeping
// the selected row (also when appear left another list's rows in the store
// to wait for this answer).
static void toast_refresh(void *context) {
  ListWin *w = context;
  if (!w->window) {
    return;
  }
  if (s_rows_owner == w && w->menu) {
    w->keep_row = menu_layer_get_selected_index(w->menu).row;
  }  // else appear kept the row while another list's rows were in the store
  load_first_page(w);
}

// ---------- action menu ----------

static void menu_filters(void *context) {
  load_first_page(context);
}

static void menu_top(void *context) {
  ListWin *w = context;
  if (w->menu) {
    char kinds[ROWSTORE_MAX + 1];
    uint16_t n = s_rows_owner == w ? row_kinds(w, kinds) : 0;
    // Centered, not top-aligned: that clamps to offset 0, keeping the first
    // heading above the first task in view (Up cannot scroll back to it).
    menu_layer_set_selected_index(w->menu, MenuIndex(0, rowskip_first(kinds, n)),
                                  MenuRowAlignCenter, true);
  }
}

static void mark_all(ListWin *w);

static void menu_mark_all(void *context) {
  mark_all(context);
}

// The row the highlight is on, or NULL (no rows, the extra last row, or a
// heading).
static const Row *selected_row(const ListWin *w, uint16_t *index) {
  if (!w->menu || s_rows_owner != w) {
    return NULL;
  }
  uint16_t i = menu_layer_get_selected_index(w->menu).row;
  const Row *row = rowstore_get(i);
  if (!row || row_is_heading(row)) {
    return NULL;
  }
  if (index) {
    *index = i;
  }
  return row;
}

// Slack threads are never marked from the watch: the Resources list and a
// Slack resource's own list offer no mark action.
static bool slack_scope(const ListWin *w) {
  if (w->kind == LIST_RESOURCE_ACTIVITY) {
    return flags_kind(w->resource_flags) == 'S';
  }
  const Row *row = w->kind == LIST_RESOURCES ? selected_row(w, NULL) : NULL;
  return row && flags_kind(row->flags) == 'S';
}

// The action menu's mark all read item: a resource's own list, and the
// selected resource on Resources, mark "its activity".
static const char *mark_label(const ListWin *w) {
  if (slack_scope(w)) {
    return NULL;
  }
  return own_list(w) || w->kind == LIST_RESOURCES
             ? "Mark its activity read\xE2\x80\xA6"
             : "Mark all read\xE2\x80\xA6";
}

// Open on desktop and Switch cmux act on the highlighted row, or in a
// resource's or task's activity list on that resource or task itself (index -1). Not while a
// request is out: its answer would be displaced.
static bool action_target(const ListWin *w, int32_t *index, uint32_t *flags) {
  if (w->loading || w->acting) {
    return false;
  }
  if (own_list(w)) {
    *index = -1;
    *flags = w->resource_flags;
    return true;
  }
  uint16_t i;
  const Row *row = selected_row(w, &i);
  if (!row) {
    return false;
  }
  *index = i;
  *flags = row->flags;
  return true;
}

static void send_action(void *context, uint8_t action) {
  ListWin *w = context;
  int32_t index;
  uint32_t flags;
  if (!action_target(w, &index, &flags)) {
    vibes_double_pulse();
    return;
  }
  w->acting = comm_request_action(w->rx, w->kind, index, action);
}

static void menu_open_desktop(void *context) {
  send_action(context, ACT_OPEN_DESKTOP);
}

static void menu_cmux(void *context) {
  send_action(context, ACT_CMUX);
}

static const ListMenuCallbacks MENU_CALLBACKS = {
    .on_filters = menu_filters,
    .on_task_view = menu_filters,
    .on_top = menu_top,
    .on_refresh = menu_filters,
    .on_mark_all = menu_mark_all,
    .on_open_desktop = menu_open_desktop,
    .on_cmux = menu_cmux,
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
  const Row *row = rowstore_get(index->row);
  return row && row_is_heading(row) ? ROW_HEADER_H : ROW_DRAW_H;
}

static void draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *context) {
  ListWin *w = context;
  menu_cell_basic_header_draw(ctx, cell, own_list(w) ? w->title : list_name(w->kind));
}

static void draw_row(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  ListWin *w = context;
  const Row *row = rowstore_get(index->row);
  if (row) {
    row_draw(ctx, cell, row);
  } else {
    // The extra last row (or a gap a lost message left).
    row_draw_text(ctx, cell, index->row >= rowstore_count() ? extra_row_text(w) : "");
  }
}

static void selection_changed(MenuLayer *menu, MenuIndex new_index, MenuIndex old_index,
                              void *context) {
  avoid_heading(context, new_index.row >= old_index.row ? 1 : -1);
  maybe_load_more(context, new_index.row);
}

// ---------- buttons ----------

static void move(ListWin *w, bool up) {
  if (!w->menu) {
    return;
  }
  if (w->kind != LIST_TASKS || s_rows_owner != w) {
    menu_layer_set_selected_next(w->menu, up, MenuRowAlignCenter, true);
    return;
  }
  // Past the heading rows, and no wrapping.
  char kinds[ROWSTORE_MAX + 1];
  uint16_t n = row_kinds(w, kinds);
  int sel = menu_layer_get_selected_index(w->menu).row;
  int to = rowskip_next(kinds, n, sel, up ? -1 : 1);
  if (to != sel) {
    menu_layer_set_selected_index(w->menu, MenuIndex(0, to), MenuRowAlignCenter, true);
  }
}

static void up_click(ClickRecognizerRef rec, void *context) {
  move(context, true);
}

static void down_click(ClickRecognizerRef rec, void *context) {
  move(context, false);
}

// Mark all read for this list as filtered; on Resources, for the selected
// resource. It always confirms first.
static void mark_all(ListWin *w) {
  if (slack_scope(w)) {
    vibes_double_pulse();
    return;
  }
  if (w->kind != LIST_RESOURCES) {
    markall_window_push(w->kind, -1);
    return;
  }
  uint16_t i;
  if (!selected_row(w, &i)) {
    vibes_double_pulse();
    return;
  }
  markall_window_push(w->kind, i);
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
  if (!row || row_is_heading(row)) {
    return;
  }
  if (w->kind == LIST_RESOURCES) {
    list_window_push(LIST_RESOURCE_ACTIVITY, i, row->title, row->flags);
  } else {
    detail_window_push(w->kind, i, row->ts);
  }
}

static void select_long_click(ClickRecognizerRef rec, void *context) {
  ListWin *w = context;
  int32_t index;
  uint32_t flags;
  bool target = action_target(w, &index, &flags);
  bool cmux = target && home_window_cmux() && (flags & RF_CMUX);
  bool task = w->kind == LIST_TASK_ACTIVITY;
  const char *open = "Open on desktop", *swtch = "Switch cmux";
  if (own_list(w)) {
    open = task ? "Open task on desktop" : "Open resource on desktop";
    swtch = task ? "Switch cmux to task" : "Switch cmux to resource";
  }
  list_menu_open(&MENU_CALLBACKS, w, filtered(w), w->kind == LIST_TASKS, mark_label(w),
                 target ? open : NULL, cmux ? swtch : NULL);
}

static void click_config(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, REPEAT_MS, up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, REPEAT_MS, down_click);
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
  bounds.size.w -= ACTION_BAR_WIDTH;  // the icon strip's
  bounds.size.h = content_h(w, bounds);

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
  w->status = status_layer_create(bounds);
  if (w->status) {
    layer_add_child(root, status_layer_get_layer(w->status));
  }
  w->settings = NULL;
  if (has_bar(w)) {
    w->settings = layer_create_with_data(
        GRect(0, bounds.size.h, bounds.size.w, BAR_H), sizeof(ListWin *));
    if (w->settings) {
      *(ListWin **)layer_get_data(w->settings) = w;
      layer_set_update_proc(w->settings, draw_bar);
      layer_add_child(root, w->settings);  // before the toast, which draws over it
    }
  }
  // The window's own click config (on the strip), not the menu's: Up/Down
  // repeat (see docs/reverse-engineering/pebble-platform.md).
  w->bar = strip_add(window, click_config, w, STRIP_UP, STRIP_OPEN, STRIP_DOWN);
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
  // Back over rows an undo or a mark all read (while another window was on
  // top) made stale, that another list replaced, or still loading for a
  // request another window's request displaced.
  bool displaced = w->loading && comm_current_receiver() != w->rx;
  if (s_rows_owner != w || w->undo_seen != toast_undo_count() || displaced) {
    w->keep_row = w->menu ? menu_layer_get_selected_index(w->menu).row : -1;
    if (toast_undo_waiting()) {
      // Asking now would drop the undo's answer (Undo from the action menu
      // that just closed); that answer reloads this list (toast_refresh).
      if (s_rows_owner != w) {
        show_status(w, STATUS_LOADING);
        reload_menu(w);
      }
      return;
    }
    load_first_page(w);
  }
}

static void window_unload(Window *window) {
  ListWin *w = list_of(window);
  comm_cancel(w->rx);
  toast_detach(window);
  strip_remove(w->bar);
  w->bar = NULL;
  if (s_rows_owner == w) {
    rowstore_reset();
    s_rows_owner = NULL;
  }
  status_layer_destroy(w->status);
  w->status = NULL;
  if (w->settings) {
    layer_destroy(w->settings);
    w->settings = NULL;
  }
  if (w->menu) {
    menu_layer_destroy(w->menu);
    w->menu = NULL;
  }
  window_destroy(window);
  w->window = NULL;
}

void list_window_push(uint8_t kind, uint16_t resource_index, const char *title,
                      uint32_t resource_flags) {
  if (kind < LIST_ACTIVITY || kind > LIST_TASK_ACTIVITY || kind == LIST_CONFIRM) {
    return;
  }
  ListWin *w = &s_lists[kind];
  if (w->window) {
    return;  // already open
  }
  w->rx = &RECEIVERS[kind];
  w->kind = kind;
  w->resource_index = resource_index;
  w->resource_flags = resource_flags;
  w->acting = false;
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
