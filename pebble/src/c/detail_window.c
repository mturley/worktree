#include "detail_window.h"

#include "comm.h"
#include "home_window.h"
#include "list_window.h"
#include "markall_window.h"
#include "proto.h"
#include "rowstore.h"
#include "status_layer.h"
#include "strip.h"
#include "toast.h"
#include "watch_time.h"

#define PAD 6
#define REPEAT_MS 100
#define LONG_MS 500
#define MENU_ITEMS 4  // Undo, Mark …, Open on desktop, Switch cmux
#define LABEL_MAX 48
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
  ActionBarLayer *bar;
  uint8_t list_kind;
  uint16_t index;
  int32_t ts;
  uint32_t flags;      // DETAIL_FLAGS: what Select may do
  char row_title[TITLE_MAX];  // the Tasks row's title and flags at push: the rows
  uint32_t row_flags;         // are gone once its activity list took the rowstore over
  bool is_task;        // a task's detail (else an event's)
  bool loaded;         // the detail arrived
  bool loading;        // a detail request is out
  bool acting;         // a mark is out
  uint32_t undo_seen;  // toast_undo_count() when the detail was requested
  char title[TITLE_MAX];
  char sub[SUB_MAX + 16];  // sub, " · ", age
  char body[BODY_MAX];
} s_d;

static char row_kind(uint32_t flags) {
  return (char)((flags & KIND_MASK) >> RF_KIND_SHIFT);
}

// ---------- status line ----------

// The content area: the window less the icon strip.
static GRect full_frame(void) {
  GRect b = layer_get_bounds(window_get_root_layer(s_d.window));
  b.size.w -= ACTION_BAR_WIDTH;
  return b;
}

// A task's detail opened from the Tasks list: Select opens its activity.
static bool opens_activity(void) {
  return s_d.is_task && s_d.list_kind == LIST_TASKS;
}

// Select's icon says what it will do: a task's detail has only the hold menu
// (from the Tasks list, Select opens its activity);
// an event's marks it read or unread, or cannot be marked (Slack, no mark).
static void update_strip(void) {
  StripIcon select = STRIP_NONE;
  if (s_d.is_task) {
    select = opens_activity() ? STRIP_OPEN : STRIP_MENU;
  } else if (s_d.loaded) {
    if (!(s_d.flags & RF_CAN_MARK) || row_kind(s_d.flags) == 'S') {
      select = STRIP_MARK_NONE;
    } else {
      select = (s_d.flags & RF_UNREAD) ? STRIP_MARK_READ : STRIP_MARK_UNREAD;
    }
  }
  strip_set(s_d.bar, BUTTON_ID_SELECT, select);
}

// Covers the whole window: loading and errors.
static void show_full(const char *text) {
  if (!s_d.status) {
    return;
  }
  status_layer_set_frame(s_d.status, full_frame());
  status_layer_set_text(s_d.status, text);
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

// The list's copy of the row follows the detail's unread and can-mark state,
// so the list shows the new unread dot; the row's kind and task bit stay. A
// task opened from an activity row writes nothing back: its unread is the
// task's overall unread, not the row's.
static void write_back_flags(uint32_t flags) {
  if (s_d.is_task && s_d.list_kind != LIST_TASKS) {
    return;
  }
  rowstore_merge_flags(s_d.index, RF_UNREAD | RF_CAN_MARK, flags);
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
  // A refresh (after an undo) keeps the reader's place.
  GPoint offset = s_d.loaded ? scroll_layer_get_content_offset(s_d.scroll) : GPointZero;
  layout();
  if (s_d.loaded) {
    scroll_layer_set_content_offset(s_d.scroll, offset, false);
  }
  s_d.loaded = true;
  s_d.loading = false;
  // A mark this detail sent was displaced by this request (an undo's refresh).
  s_d.acting = false;
  write_back_flags(s_d.flags);
  update_strip();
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
  // the list's copy of the row. Every window underneath (Home's counts
  // included) is stale now and reloads when it appears; this one is not.
  s_d.acting = false;
  int32_t flags;
  if (comm_find_int(iter, MESSAGE_KEY_DETAIL_FLAGS, &flags)) {
    s_d.flags = (uint32_t)flags;
    write_back_flags(s_d.flags);
    update_strip();
    toast_note_change();
    s_d.undo_seen = toast_undo_count();
  }
  toast_show_answer(iter, toast);
}

static void on_error(int32_t code, const char *text) {
  if (!s_d.window) {
    return;
  }
  s_d.acting = false;
  s_d.loading = false;
  const char *msg = status_error_text(code, text);
  if (s_d.loaded && code != ERR_LOGGED_OUT && code != ERR_NOT_CONFIGURED) {
    toast_show(msg, false);
  } else {
    show_full(msg);
  }
}

static const CommReceiver RECEIVER = {on_message, on_error};

static void request_detail(void) {
  s_d.undo_seen = toast_undo_count();
  s_d.loading = true;
  s_d.acting = false;  // this request displaces a mark's, whose answer is dropped
  comm_request_detail(&RECEIVER, s_d.list_kind, s_d.index);
}

// After an undo, whatever it undid may be this event's own flags; and a
// detail still loading had its request displaced by the undo's.
static void toast_refresh(void *context) {
  if (s_d.window && (s_d.loaded || s_d.loading)) {
    request_detail();
  }
}

// ---------- mark all read and the action menu ----------

// Slack messages are never marked from the watch, and a detail not yet
// loaded can't say what it is.
static bool can_mark_all(void) {
  return s_d.loaded && (s_d.is_task || row_kind(s_d.flags) != 'S');
}

// An event: its resource's unread; a task: its unread activity. It always
// confirms first.
static void mark_all(void) {
  if (!can_mark_all()) {
    vibes_double_pulse();
    return;
  }
  markall_window_push(s_d.list_kind, s_d.index);
}

// What a menu item does, as its action_data. Items that open a window wait
// for the menu to close (s_after_menu).
enum { ITEM_UNDO = 1, ITEM_MARK_ALL, ITEM_OPEN, ITEM_CMUX };

static char s_undo_label[LABEL_MAX];  // the open menu keeps this pointer
static uintptr_t s_after_menu;

// Open on desktop and Switch cmux: the phone answers with a toast.
static void send_action(uint8_t action) {
  if (s_d.acting || !comm_request_action(&RECEIVER, s_d.list_kind, s_d.index, action)) {
    return;
  }
  s_d.acting = true;
}

static void menu_act(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  uintptr_t what = (uintptr_t)action_menu_item_get_action_data(item);
  if (what == ITEM_OPEN) {
    send_action(ACT_OPEN_DESKTOP);
  } else if (what == ITEM_CMUX) {
    send_action(ACT_CMUX);
  } else {
    s_after_menu = what;
  }
}

static void menu_closed(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
  uintptr_t what = s_after_menu;
  s_after_menu = 0;
  if (what == ITEM_UNDO) {
    markall_window_push_undo();
  } else if (what == ITEM_MARK_ALL && s_d.window) {
    mark_all();
  }
}

static void open_action_menu(void) {
  ActionMenuLevel *root = action_menu_level_create(MENU_ITEMS);
  if (!root) {
    return;
  }
  s_after_menu = 0;
  uint16_t n = 0;
  if (toast_undo_pending()) {
    toast_undo_title(s_undo_label, sizeof(s_undo_label));
    action_menu_level_add_action(root, s_undo_label, menu_act, (void *)ITEM_UNDO);
    n++;
  }
  if (can_mark_all()) {
    n++;
    action_menu_level_add_action(root,
                                 s_d.is_task ? "Mark its activity read\xE2\x80\xA6"
                                             : "Mark resource read\xE2\x80\xA6",
                                 menu_act, (void *)ITEM_MARK_ALL);
  }
  // A detail still loading can't say what it is, and a request out would be
  // displaced by this one.
  if (s_d.loaded && !s_d.loading) {
    action_menu_level_add_action(root, "Open on desktop", menu_act, (void *)ITEM_OPEN);
    n++;
    if (home_window_cmux() && (s_d.flags & RF_CMUX)) {
      action_menu_level_add_action(root, "Switch cmux", menu_act, (void *)ITEM_CMUX);
      n++;
    }
  }
  if (n == 0) {
    action_menu_hierarchy_destroy(root, NULL, NULL);
    vibes_double_pulse();
    return;
  }
  ActionMenuConfig config = {
      .root_level = root,
      .colors = {.background = GColorCobaltBlue, .foreground = GColorWhite},
      .align = ActionMenuAlignCenter,
      .did_close = menu_closed,
  };
  if (!action_menu_open(&config)) {
    action_menu_hierarchy_destroy(root, NULL, NULL);
  }
}

// ---------- buttons ----------

static void up_click(ClickRecognizerRef rec, void *context) {
  scroll_layer_scroll_up_click_handler(rec, s_d.scroll);
}

static void down_click(ClickRecognizerRef rec, void *context) {
  scroll_layer_scroll_down_click_handler(rec, s_d.scroll);
}

// Select on a task from the Tasks list opens its activity (replacing the detail); on an event it
// toggles read/unread. Slack rows and rows that cannot be
// marked answer with a double vibe; so does a mark already out.
static void select_click(ClickRecognizerRef rec, void *context) {
  if (opens_activity()) {
    // The activity list replaces this detail (Back returns to the Tasks list):
    // its rows open their own details, and this window is a singleton. The
    // list copies the title when pushed; removing this window afterwards
    // keeps the Tasks list from appearing in between, and its unload cancels
    // only this window's own request.
    Window *self = s_d.window;
    list_window_push(LIST_TASK_ACTIVITY, s_d.index, s_d.row_title, s_d.row_flags);
    window_stack_remove(self, false);
    return;
  }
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

static void select_long_click(ClickRecognizerRef rec, void *context) {
  open_action_menu();
}

// The window's own provider, not the scroll layer's.
static void click_config(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, REPEAT_MS, up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, REPEAT_MS, down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, LONG_MS, select_long_click, NULL);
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
  bounds.size.w -= ACTION_BAR_WIDTH;  // the icon strip's
  s_d.scroll = scroll_layer_create(bounds);
  if (!s_d.scroll) {
    return;
  }
  s_d.title_layer = add_text(GRect(PAD, PAD, bounds.size.w - 2 * PAD, 24), FONT_KEY_GOTHIC_24_BOLD);
  s_d.sub_layer = add_text(GRect(PAD, 40, bounds.size.w - 2 * PAD, 18), FONT_KEY_GOTHIC_14);
  s_d.body_layer = add_text(GRect(PAD, 60, bounds.size.w - 2 * PAD, 18), FONT_KEY_GOTHIC_18);
  layer_add_child(root, scroll_layer_get_layer(s_d.scroll));
  s_d.status = status_layer_create(bounds);
  if (s_d.status) {
    layer_add_child(root, status_layer_get_layer(s_d.status));
  }
  s_d.bar = strip_add(window, click_config, NULL, STRIP_UP, STRIP_NONE, STRIP_DOWN);
  update_strip();
  show_full(STATUS_LOADING);
  if (!s_d.title_layer || !s_d.sub_layer || !s_d.body_layer) {
    show_full(STATUS_FAILED);
    return;
  }
  request_detail();
}

// Back on screen after a mark all read or an undo over another window, or
// with its request displaced by another window's: ask again. (The first
// appear follows load's own request.) Not while the undo's request is out
// (Undo from the action menu that just closed): asking would drop its
// answer, which reloads this detail instead (toast_refresh).
static void window_appear(Window *window) {
  toast_attach(window, toast_refresh, NULL);
  bool displaced = s_d.loading && comm_current_receiver() != &RECEIVER;
  bool stale = (s_d.loaded && s_d.undo_seen != toast_undo_count()) || displaced;
  if (stale && !toast_undo_waiting()) {
    request_detail();
  }
}

static void window_unload(Window *window) {
  comm_cancel(&RECEIVER);
  toast_detach(window);
  strip_remove(s_d.bar);
  s_d.bar = NULL;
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
  const Row *row = rowstore_get(index);
  copy_str(s_d.row_title, sizeof(s_d.row_title), row ? row->title : NULL);
  s_d.row_flags = row ? row->flags : 0;
  s_d.is_task = list_kind == LIST_TASKS || (row && (row->flags & RF_TASK));
  s_d.loaded = false;
  s_d.loading = false;
  s_d.acting = false;
  s_d.window = window_create();
  if (!s_d.window) {
    return;
  }
  window_set_window_handlers(s_d.window, (WindowHandlers){
                                             .load = window_load,
                                             .appear = window_appear,
                                             .unload = window_unload,
                                         });
  window_stack_push(s_d.window, true);
}
