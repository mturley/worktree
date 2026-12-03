// A list's hold-Select ActionMenu: Unread only, Humans only, Type ▸ (home's
// type filter items grouped by source, plus Clear filter), Jump to top and
// Refresh (the filter items only on filtered lists). A filter choice is saved (filters_store) before on_filters runs.
#pragma once

#include <pebble.h>

typedef struct {
  void (*on_filters)(void *context);  // the filters changed: reload page 0
  void (*on_top)(void *context);      // Jump to top
  void (*on_refresh)(void *context);  // Refresh
} ListMenuCallbacks;

// cb must outlive the menu (a static). context is passed back to each.
// with_filters false leaves out Unread only, Humans only and Type ▸ (for
// lists whose routes take no filters: Tasks, Resources).
void list_menu_open(const ListMenuCallbacks *cb, void *context, bool with_filters);
