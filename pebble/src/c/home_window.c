#include "home_window.h"

#include "comm.h"
#include "glance.h"
#include "home_cache.h"
#include "list_window.h"
#include "markall_window.h"
#include "proto.h"
#include "status_layer.h"
#include "toast.h"
#include "watch_time.h"

#define HEADER_H MENU_CELL_BASIC_HEADER_HEIGHT
#define ROW_H 44
#define TYPE_TEXT 32

static Window *s_window;
static MenuLayer *s_menu;
static StatusLayer *s_status;

static HomeCounts s_counts;
static bool s_have_counts;  // from the cache or the server
static bool s_fresh;        // from the server, this run, and no error since
static bool s_cmux;
static char s_header[32];
static char s_undo_label[48];  // the open action menu keeps this pointer
static uint32_t s_undo_seen;   // toast_undo_count() when the counts were requested
static bool s_loading;         // a home request is out
static bool s_mark_all;        // the action menu chose Mark everything read…
static bool s_logout;          // the action menu chose Log out

static uint8_t s_type_count;
static char s_type_group[HOME_TYPES_MAX][TYPE_TEXT];
static char s_type_label[HOME_TYPES_MAX][TYPE_TEXT];

static const char *const ROW_TITLES[HOME_ROW_COUNT] = {"Activity", "Tasks", "Resources"};

// ---------- state ----------

static void load_cache(void) {
  uint8_t buf[HOME_CACHE_SIZE];
  if (persist_get_size(PERSIST_KEY_HOME) != HOME_CACHE_SIZE) {
    return;
  }
  if (persist_read_data(PERSIST_KEY_HOME, buf, sizeof(buf)) == HOME_CACHE_SIZE &&
      home_cache_decode(buf, sizeof(buf), &s_counts)) {
    s_have_counts = true;
  }
}

static void save_cache(void) {
  uint8_t buf[HOME_CACHE_SIZE];
  home_cache_encode(&s_counts, buf, sizeof(buf));
  persist_write_data(PERSIST_KEY_HOME, buf, sizeof(buf));
}

// Copies src, cut on a UTF-8 boundary to fit n bytes.
static void copy_text(char *dst, size_t n, const char *src) {
  size_t len = src ? strlen(src) : 0;
  if (len >= n) {
    len = n - 1;
    while (len > 0 && ((uint8_t)src[len] & 0xC0) == 0x80) {
      len--;
    }
  }
  if (len) {
    memcpy(dst, src, len);
  }
  dst[len] = '\0';
}

// ---------- view ----------

// The status line covers everything while there are no counts to show, and
// sits under the rows otherwise, so cached counts stay visible.
static void show_status(const char *text) {
  if (!s_window || !s_status) {
    return;
  }
  GRect b = layer_get_bounds(window_get_root_layer(s_window));
  int16_t top = HEADER_H + HOME_ROW_COUNT * ROW_H;
  status_layer_set_frame(s_status, s_have_counts
                                       ? GRect(0, top, b.size.w, b.size.h - top)
                                       : b);
  status_layer_set_text(s_status, text);
}

static void refresh_view(void) {
  if (s_fresh) {
    snprintf(s_header, sizeof(s_header), "worktree");
  } else {
    home_cache_age_text(&s_counts, (int32_t)time(NULL), watch_utc_offset(), s_header,
                        sizeof(s_header));
    if (!s_header[0]) {
      snprintf(s_header, sizeof(s_header), "worktree");
    }
  }
  if (s_menu) {
    menu_layer_reload_data(s_menu);
  }
}

static const CommReceiver RECEIVER;

static void request_home(void) {
  s_undo_seen = toast_undo_count();
  s_loading = true;
  show_status(STATUS_LOADING);
  comm_request_home(&RECEIVER);
}

// ---------- phone messages ----------

static void on_counts(DictionaryIterator *iter) {
  int32_t v;
  HomeCounts c = {0};
  comm_find_int(iter, MESSAGE_KEY_HOME_ACT_UNREAD, &c.act_unread);
  comm_find_int(iter, MESSAGE_KEY_HOME_TASKS_OPEN, &c.tasks_open);
  comm_find_int(iter, MESSAGE_KEY_HOME_TASKS_UNREAD, &c.tasks_unread);
  comm_find_int(iter, MESSAGE_KEY_HOME_RES_COUNT, &c.res_count);
  comm_find_int(iter, MESSAGE_KEY_HOME_RES_UNREAD, &c.res_unread);
  c.fetched_at = (int32_t)time(NULL);
  s_cmux = comm_find_int(iter, MESSAGE_KEY_HOME_CMUX, &v) && v;
  s_counts = c;
  s_loading = false;
  s_have_counts = true;
  s_fresh = true;
  s_type_count = 0;  // this home's type filters follow
  save_cache();
  glance_update(&s_counts);
  show_status(NULL);
  refresh_view();
}

static void on_type_filter(DictionaryIterator *iter, int32_t index) {
  if (index < 0 || index >= HOME_TYPES_MAX) {
    return;
  }
  copy_text(s_type_group[index], TYPE_TEXT, comm_find_str(iter, MESSAGE_KEY_TF_GROUP));
  copy_text(s_type_label[index], TYPE_TEXT, comm_find_str(iter, MESSAGE_KEY_TF_LABEL));
  if (index >= s_type_count) {
    s_type_count = (uint8_t)(index + 1);
  }
}

static void on_message(DictionaryIterator *iter) {
  int32_t v;
  if (comm_find_int(iter, MESSAGE_KEY_HOME_ACT_UNREAD, &v)) {
    on_counts(iter);
  } else if (comm_find_int(iter, MESSAGE_KEY_TF_INDEX, &v)) {
    on_type_filter(iter, v);
  }
}

static void on_error(int32_t code, const char *text) {
  s_loading = false;
  s_fresh = false;
  refresh_view();
  show_status(status_error_text(code, text));
}

static const CommReceiver RECEIVER = {.on_message = on_message, .on_error = on_error};

// ---------- action menu (hold Select) ----------

static void action_refresh(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  request_home();
}

// Log out forgets the login on the phone and, here, the counts (with the
// header's "as of …") and the pending undo: they belong to the session that
// is gone. The phone answers ERR_NOT_CONFIGURED.
static void log_out(void) {
  s_counts = (HomeCounts){0};
  s_have_counts = false;
  s_fresh = false;
  toast_clear();
  s_cmux = false;
  s_type_count = 0;
  persist_delete(PERSIST_KEY_HOME);
  glance_clear();
  refresh_view();
  comm_request_logout(&RECEIVER);
}

// Mark everything read opens a window, so it waits for the menu to close.
static void action_menu_closed(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
  if (s_mark_all) {
    s_mark_all = false;
    markall_window_push(0, -1);
  }
  if (s_logout) {
    s_logout = false;
    log_out();
  }
}

static void action_undo(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  toast_undo_now();
}

static void action_log_out(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  s_logout = true;
}

static void action_mark_all(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  s_mark_all = true;
}

static void open_action_menu(void) {
  ActionMenuLevel *root = action_menu_level_create(4);
  if (!root) {
    return;
  }
  s_mark_all = false;
  s_logout = false;
  if (toast_undo_pending()) {
    toast_undo_title(s_undo_label, sizeof(s_undo_label), false);
    action_menu_level_add_action(root, s_undo_label, action_undo, NULL);
  }
  action_menu_level_add_action(root, "Refresh", action_refresh, NULL);
  action_menu_level_add_action(root, "Mark everything read\xE2\x80\xA6", action_mark_all, NULL);
  action_menu_level_add_action(root, "Log out", action_log_out, NULL);
  ActionMenuConfig config = {
      .root_level = root,
      .colors = {.background = GColorCobaltBlue, .foreground = GColorWhite},
      .align = ActionMenuAlignCenter,
      .did_close = action_menu_closed,
  };
  if (!action_menu_open(&config)) {
    action_menu_hierarchy_destroy(root, NULL, NULL);
  }
}

// ---------- menu ----------

static uint16_t num_rows(MenuLayer *menu, uint16_t section, void *context) {
  return HOME_ROW_COUNT;
}

static int16_t header_height(MenuLayer *menu, uint16_t section, void *context) {
  return HEADER_H;
}

static int16_t cell_height(MenuLayer *menu, MenuIndex *index, void *context) {
  return ROW_H;
}

static void draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *context) {
  menu_cell_basic_header_draw(ctx, cell, s_header);
}

static void draw_row(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  char sub[40];
  if (s_have_counts) {
    home_cache_row_text(&s_counts, index->row, sub, sizeof(sub));
  }
  menu_cell_basic_draw(ctx, cell, ROW_TITLES[index->row], s_have_counts ? sub : NULL, NULL);
}

static void open_selected(void) {
  static const uint8_t LISTS[HOME_ROW_COUNT] = {LIST_ACTIVITY, LIST_TASKS, LIST_RESOURCES};
  if (!s_menu) {
    return;
  }
  uint16_t row = menu_layer_get_selected_index(s_menu).row;
  if (row < HOME_ROW_COUNT) {
    list_window_push(LISTS[row], 0, NULL, 0);
  }
}

// ---------- buttons ----------

static void move(bool up) {
  if (s_menu) {
    menu_layer_set_selected_next(s_menu, up, MenuRowAlignCenter, true);
  }
}

static void up_click(ClickRecognizerRef rec, void *context) {
  move(true);
}

static void down_click(ClickRecognizerRef rec, void *context) {
  move(false);
}

static void double_up_click(ClickRecognizerRef rec, void *context) {
  toast_double_click_up();
}

// Mark everything read, after its confirmation.
static void double_down_click(ClickRecognizerRef rec, void *context) {
  markall_window_push(0, -1);
}

static void select_click(ClickRecognizerRef rec, void *context) {
  open_selected();
}

static void select_long_click(ClickRecognizerRef rec, void *context) {
  open_action_menu();
}

// The window's own click config, not the menu's, to have double clicks beside
// the single ones (as the lists do).
static void click_config(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 100, up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 100, down_click);
  window_multi_click_subscribe(BUTTON_ID_UP, 2, 2, 0, true, double_up_click);
  window_multi_click_subscribe(BUTTON_ID_DOWN, 2, 2, 0, true, double_down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, 500, select_long_click, NULL);
}

// ---------- window ----------

// An undo's answer arrived while Home is on top.
static void toast_refresh(void *context) {
  request_home();
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);

  s_menu = menu_layer_create(bounds);
  if (s_menu) {
    menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks){
                                               .get_num_rows = num_rows,
                                               .get_header_height = header_height,
                                               .get_cell_height = cell_height,
                                               .draw_header = draw_header,
                                               .draw_row = draw_row,
                                           });
    menu_layer_set_highlight_colors(s_menu, GColorCobaltBlue, GColorWhite);
    window_set_click_config_provider(window, click_config);
    layer_add_child(root, menu_layer_get_layer(s_menu));
  }
  s_status = status_layer_create(bounds);
  if (s_status) {
    layer_add_child(root, status_layer_get_layer(s_status));
  }

  load_cache();
  refresh_view();
  request_home();
}

// Back on screen after an undo, a mark or a mark all read over another
// window: the counts it changed are stale (the first appear is load's own
// request). So are counts still loading for a request another window's
// displaced. While the undo's request is out (Undo from the action menu that
// just closed), asking would drop its answer: that answer reloads Home
// instead (toast_refresh).
static void window_appear(Window *window) {
  toast_attach(window, toast_refresh, NULL);
  bool displaced = s_loading && comm_current_receiver() != &RECEIVER;
  if ((s_undo_seen != toast_undo_count() || displaced) && !toast_undo_waiting()) {
    request_home();
  }
}

static void window_unload(Window *window) {
  comm_cancel(&RECEIVER);
  toast_detach(window);
  status_layer_destroy(s_status);
  s_status = NULL;
  if (s_menu) {
    menu_layer_destroy(s_menu);
    s_menu = NULL;
  }
}

void home_window_push(void) {
  if (!s_window) {
    s_window = window_create();
    if (!s_window) {
      return;
    }
    window_set_window_handlers(s_window, (WindowHandlers){
                                             .load = window_load,
                                             .appear = window_appear,
                                             .unload = window_unload,
                                         });
  }
  window_stack_push(s_window, true);
}

void home_window_destroy(void) {
  if (s_window) {
    window_destroy(s_window);
    s_window = NULL;
  }
}

uint8_t home_window_type_count(void) {
  return s_type_count;
}

const char *home_window_type_group(uint8_t i) {
  return i < s_type_count ? s_type_group[i] : "";
}

const char *home_window_type_label(uint8_t i) {
  return i < s_type_count ? s_type_label[i] : "";
}

bool home_window_cmux(void) {
  return s_cmux;
}
