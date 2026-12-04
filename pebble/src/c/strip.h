// The icon strip: a black ActionBarLayer down the window's right edge with
// one icon per button, so the user can see what Up, Select and Down do on
// every list, detail and confirmation screen. Icons are PNG resources loaded
// once and shared by every strip; strip_deinit frees them at exit.
//
// Content layers of a window with a strip are ACTION_BAR_WIDTH narrower (and
// so is the toast, which attaches itself over the content width).
#pragma once

#include <pebble.h>

typedef enum {
  STRIP_NONE,  // no icon
  STRIP_UP,
  STRIP_DOWN,
  STRIP_OPEN,  // open arrow with three dots under it (hold: menu)
  STRIP_MENU,
  STRIP_MARK_READ,
  STRIP_MARK_UNREAD,
  STRIP_MARK_NONE,  // an event that cannot be marked
  STRIP_CHECK,
} StripIcon;

// Adds the strip to w. cfg is the window's own click config provider (the bar
// takes the window's click config over, so the provider moves onto it); ctx
// is passed to it. NULL when out of memory.
ActionBarLayer *strip_add(Window *w, ClickConfigProvider cfg, void *ctx, StripIcon up,
                          StripIcon select, StripIcon down);

// Shows icon on button b (UP, SELECT or DOWN); STRIP_NONE clears it.
void strip_set(ActionBarLayer *bar, ButtonId b, StripIcon icon);

// Destroys the strip (NULL is fine); call from the window's unload.
void strip_remove(ActionBarLayer *bar);

// Frees the shared icons; call at exit.
void strip_deinit(void);
