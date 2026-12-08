#include "task_view_store.h"

#include <pebble.h>

#include "home_cache.h"

static TaskView s_view;
static bool s_loaded;

TaskView task_view_store_get(void) {
  if (!s_loaded) {
    s_loaded = true;
    TaskView v;
    if (persist_get_size(PERSIST_KEY_TASK_VIEW) == (int)sizeof(v) &&
        persist_read_data(PERSIST_KEY_TASK_VIEW, &v, sizeof(v)) == (int)sizeof(v) &&
        v.sort < TASK_SORT_COUNT) {
      s_view = v;
    } else {
      s_view = task_view_default();
    }
  }
  return s_view;
}

void task_view_store_set(TaskView v) {
  s_view = v;
  s_loaded = true;
  persist_write_data(PERSIST_KEY_TASK_VIEW, &v, sizeof(v));
}
