#include "filters_store.h"

#include <pebble.h>

#include "home_cache.h"

static Filters s_filters;
static bool s_loaded;

Filters filters_store_get(void) {
  if (!s_loaded) {
    s_loaded = true;
    Filters f;
    if (persist_get_size(PERSIST_KEY_FILTERS) == (int)sizeof(f) &&
        persist_read_data(PERSIST_KEY_FILTERS, &f, sizeof(f)) == (int)sizeof(f)) {
      s_filters = f;
    } else {
      s_filters = filters_default();
    }
  }
  return s_filters;
}

void filters_store_set(Filters f) {
  s_filters = f;
  s_loaded = true;
  persist_write_data(PERSIST_KEY_FILTERS, &f, sizeof(f));
}
