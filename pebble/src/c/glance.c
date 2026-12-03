#include "glance.h"

#include <pebble.h>

static char s_text[48];

static void reload(AppGlanceReloadSession *session, size_t limit, void *context) {
  if (limit < 1) {
    return;
  }
  AppGlanceSlice slice = {
      .layout = {.icon = APP_GLANCE_SLICE_DEFAULT_ICON, .subtitle_template_string = s_text},
      .expiration_time = APP_GLANCE_SLICE_NO_EXPIRATION,
  };
  AppGlanceResult r = app_glance_add_slice(session, slice);
  if (r != APP_GLANCE_RESULT_SUCCESS) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "app_glance_add_slice: %d", (int)r);
  }
}

static void reload_none(AppGlanceReloadSession *session, size_t limit, void *context) {}

void glance_clear(void) {
  app_glance_reload(reload_none, NULL);
}

void glance_update(const HomeCounts *c) {
  home_cache_glance_text(c, s_text, sizeof(s_text));
  app_glance_reload(reload, NULL);
}
