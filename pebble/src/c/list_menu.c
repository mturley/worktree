#include "list_menu.h"

#include "filters_store.h"
#include "home_window.h"
#include "markall_window.h"
#include "proto.h"
#include "task_view_store.h"
#include "toast.h"

// The menu font lacks U+2713 and U+25B8 (they draw as rectangles on emery), so
// a toggle reads "<name>: On|Off" and a submenu ends with an ellipsis.
#define MORE "\xE2\x80\xA6"  // "…"
#define LABEL_MAX 48
#define ROOT_ITEMS 11
#define VIEW_OPTIONS 4

// The ActionMenu keeps label pointers, not copies, so the labels of the one
// open menu live here until it closes.
static char s_undo_label[LABEL_MAX];
static char s_unread_label[LABEL_MAX];
static char s_humans_label[LABEL_MAX];
static char s_type_labels[HOME_TYPES_MAX][LABEL_MAX];
static char s_group_labels[HOME_TYPES_MAX][LABEL_MAX];
static char s_view_labels[VIEW_OPTIONS][LABEL_MAX];
static char s_sort_labels[TASK_SORT_COUNT][LABEL_MAX];

// The view options View… offers, in order (the name is the label's).
static const struct {
  uint8_t bit;
  const char *name;
} VIEW_ITEMS[VIEW_OPTIONS] = {
    {TV_PIN_IN_PROGRESS, "Pin in progress"},
    {TV_PIN_STARRED, "Pin starred"},
    {TV_SHOW_COMPLETED, "Show completed"},
    {TV_INCLUDE_ARCHIVED, "Include archived"},
};

static const ListMenuCallbacks *s_cb;
static void *s_context;
// Undo or Mark all read was chosen: each opens a window, so it runs once the
// menu has closed rather than under the closing menu.
static bool s_undo;
static bool s_mark_all;

// What an item does, as its action_data: a FB_* bit, a type index, or one of
// these.
enum {
  ITEM_UNDO = 1,
  ITEM_UNREAD,
  ITEM_HUMANS,
  ITEM_CLEAR_TYPES,
  ITEM_TOP,
  ITEM_REFRESH,
  ITEM_MARK_ALL,
  ITEM_OPEN,
  ITEM_CMUX,
  ITEM_TYPE_BASE = 0x100,  // + the type filter item's index
  ITEM_VIEW_BASE = 0x200,  // + the TV_* bit toggled
  ITEM_SORT_BASE = 0x300,  // + the sort index
};

static void set_label(char *out, const char *text, bool on) {
  snprintf(out, LABEL_MAX, "%s: %s", text, on ? "On" : "Off");
}

static void act(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  uintptr_t what = (uintptr_t)action_menu_item_get_action_data(item);
  if (what >= ITEM_VIEW_BASE) {
    TaskView v = task_view_store_get();
    if (what >= ITEM_SORT_BASE) {
      v.sort = (uint8_t)(what - ITEM_SORT_BASE);
    } else {
      v.bits ^= (uint8_t)(what - ITEM_VIEW_BASE);
    }
    task_view_store_set(v);
    s_cb->on_task_view(s_context);
    return;
  }
  Filters f = filters_store_get();
  switch (what) {
    case ITEM_UNDO:
      s_undo = true;
      return;
    case ITEM_TOP:
      s_cb->on_top(s_context);
      return;
    case ITEM_REFRESH:
      s_cb->on_refresh(s_context);
      return;
    case ITEM_MARK_ALL:
      s_mark_all = true;
      return;
    case ITEM_OPEN:
      s_cb->on_open_desktop(s_context);
      return;
    case ITEM_CMUX:
      s_cb->on_cmux(s_context);
      return;
    case ITEM_UNREAD:
      f.bits ^= FB_UNREAD_ONLY;
      break;
    case ITEM_HUMANS:
      f.bits ^= FB_HUMANS_ONLY;
      break;
    case ITEM_CLEAR_TYPES:
      f.types = 0;
      break;
    default:
      filters_toggle_type(&f, (uint8_t)(what - ITEM_TYPE_BASE));
      break;
  }
  filters_store_set(f);
  s_cb->on_filters(s_context);
}

static void add(ActionMenuLevel *level, const char *label, uintptr_t what) {
  action_menu_level_add_action(level, label, act, (void *)what);
}

static void closed(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
  if (s_undo) {
    s_undo = false;
    markall_window_push_undo();
  }
  if (s_mark_all) {
    s_mark_all = false;
    s_cb->on_mark_all(s_context);
  }
}

// Type…: one level per source group (consecutive items with the same group,
// in TF_INDEX order), then Clear filter. NULL when out of memory.
static ActionMenuLevel *type_level(Filters f) {
  uint8_t n = home_window_type_count();
  uint8_t n_groups = 0;
  for (uint8_t i = 0; i < n; i++) {
    if (i == 0 || strcmp(home_window_type_group(i), home_window_type_group(i - 1)) != 0) {
      n_groups++;
    }
  }
  ActionMenuLevel *level = action_menu_level_create(n_groups + 1);
  if (!level) {
    return NULL;
  }
  uint8_t g = 0;
  for (uint8_t start = 0; start < n;) {
    const char *group = home_window_type_group(start);
    uint8_t end = start + 1;
    while (end < n && strcmp(home_window_type_group(end), group) == 0) {
      end++;
    }
    ActionMenuLevel *child = action_menu_level_create(end - start);
    if (child) {
      for (uint8_t i = start; i < end; i++) {
        set_label(s_type_labels[i], home_window_type_label(i), f.types & (1u << i));
        add(child, s_type_labels[i], ITEM_TYPE_BASE + i);
      }
      snprintf(s_group_labels[g], LABEL_MAX, "%s" MORE, group);
      action_menu_level_add_child(level, child, s_group_labels[g]);
      g++;
    }
    start = end;
  }
  add(level, "Clear filter", ITEM_CLEAR_TYPES);
  return level;
}

// View… (the pins, completed, archived) and Sort… for the Tasks list. Include
// archived only matters while completed tasks show, so it only appears then.
static void add_task_view(ActionMenuLevel *root) {
  TaskView v = task_view_store_get();
  ActionMenuLevel *view = action_menu_level_create(VIEW_OPTIONS);
  if (view) {
    for (int i = 0; i < VIEW_OPTIONS; i++) {
      if (VIEW_ITEMS[i].bit == TV_INCLUDE_ARCHIVED && !(v.bits & TV_SHOW_COMPLETED)) {
        continue;
      }
      set_label(s_view_labels[i], VIEW_ITEMS[i].name, v.bits & VIEW_ITEMS[i].bit);
      add(view, s_view_labels[i], ITEM_VIEW_BASE + VIEW_ITEMS[i].bit);
    }
    action_menu_level_add_child(root, view, "View" MORE);
  }
  ActionMenuLevel *sort = action_menu_level_create(TASK_SORT_COUNT);
  if (sort) {
    for (int i = 0; i < TASK_SORT_COUNT; i++) {
      if (i == v.sort) {
        set_label(s_sort_labels[i], task_view_sort_label((uint8_t)i), true);
      } else {
        snprintf(s_sort_labels[i], LABEL_MAX, "%s", task_view_sort_label((uint8_t)i));
      }
      add(sort, s_sort_labels[i], ITEM_SORT_BASE + i);
    }
    action_menu_level_add_child(root, sort, "Sort" MORE);
  }
}

void list_menu_open(const ListMenuCallbacks *cb, void *context, bool with_filters,
                    bool with_task_view, const char *mark_label, const char *open_label,
                    const char *cmux_label) {
  ActionMenuLevel *root = action_menu_level_create(ROOT_ITEMS);
  if (!root) {
    return;
  }
  s_cb = cb;
  s_context = context;
  s_mark_all = false;
  s_undo = false;
  if (toast_undo_pending()) {
    toast_undo_title(s_undo_label, sizeof(s_undo_label));
    add(root, s_undo_label, ITEM_UNDO);
  }
  if (with_filters) {
    Filters f = filters_store_get();
    set_label(s_unread_label, "Unread only", f.bits & FB_UNREAD_ONLY);
    set_label(s_humans_label, "Humans only", f.bits & FB_HUMANS_ONLY);
    add(root, s_unread_label, ITEM_UNREAD);
    add(root, s_humans_label, ITEM_HUMANS);
    ActionMenuLevel *types = type_level(f);
    if (types) {
      action_menu_level_add_child(root, types, "Type" MORE);
    }
  }
  if (with_task_view) {
    add_task_view(root);
  }
  add(root, "Jump to top", ITEM_TOP);
  add(root, "Refresh", ITEM_REFRESH);
  if (mark_label) {
    add(root, mark_label, ITEM_MARK_ALL);
  }
  if (open_label) {
    add(root, open_label, ITEM_OPEN);
  }
  if (cmux_label) {
    add(root, cmux_label, ITEM_CMUX);
  }
  ActionMenuConfig config = {
      .root_level = root,
      .colors = {.background = GColorCobaltBlue, .foreground = GColorWhite},
      .align = ActionMenuAlignCenter,
      .did_close = closed,
  };
  if (!action_menu_open(&config)) {
    action_menu_hierarchy_destroy(root, NULL, NULL);
  }
}
