#include "strip.h"

static GBitmap *s_icons[STRIP_CHECK + 1];

static const uint32_t RESOURCES[STRIP_CHECK + 1] = {
    [STRIP_UP] = RESOURCE_ID_IMAGE_UP,
    [STRIP_DOWN] = RESOURCE_ID_IMAGE_DOWN,
    [STRIP_OPEN] = RESOURCE_ID_IMAGE_OPEN,
    [STRIP_MENU] = RESOURCE_ID_IMAGE_MENU,
    [STRIP_MARK_READ] = RESOURCE_ID_IMAGE_MARK_READ,
    [STRIP_MARK_UNREAD] = RESOURCE_ID_IMAGE_MARK_UNREAD,
    [STRIP_MARK_NONE] = RESOURCE_ID_IMAGE_MARK_NONE,
    [STRIP_CHECK] = RESOURCE_ID_IMAGE_CHECK,
};

// Resource bitmaps, not font glyphs: the watch fonts may lack the symbols.
static GBitmap *icon_bitmap(StripIcon icon) {
  if (icon <= STRIP_NONE || icon > STRIP_CHECK) {
    return NULL;
  }
  if (!s_icons[icon]) {
    s_icons[icon] = gbitmap_create_with_resource(RESOURCES[icon]);
  }
  return s_icons[icon];
}

void strip_set(ActionBarLayer *bar, ButtonId b, StripIcon icon) {
  if (!bar) {
    return;
  }
  GBitmap *bitmap = icon_bitmap(icon);
  if (bitmap) {
    action_bar_layer_set_icon(bar, b, bitmap);
  } else {
    action_bar_layer_clear_icon(bar, b);
  }
}

ActionBarLayer *strip_add(Window *w, ClickConfigProvider cfg, void *ctx, StripIcon up,
                          StripIcon select, StripIcon down) {
  ActionBarLayer *bar = action_bar_layer_create();
  if (!bar) {
    return NULL;
  }
  action_bar_layer_set_background_color(bar, GColorBlack);
  action_bar_layer_add_to_window(bar, w);
  action_bar_layer_set_context(bar, ctx);
  action_bar_layer_set_click_config_provider(bar, cfg);
  strip_set(bar, BUTTON_ID_UP, up);
  strip_set(bar, BUTTON_ID_SELECT, select);
  strip_set(bar, BUTTON_ID_DOWN, down);
  return bar;
}

void strip_remove(ActionBarLayer *bar) {
  if (bar) {
    action_bar_layer_destroy(bar);
  }
}

void strip_deinit(void) {
  for (int i = 0; i <= STRIP_CHECK; i++) {
    if (s_icons[i]) {
      gbitmap_destroy(s_icons[i]);
      s_icons[i] = NULL;
    }
  }
}
