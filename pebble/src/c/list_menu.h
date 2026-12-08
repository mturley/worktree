// A list's hold-Select ActionMenu: Unread only, Humans only, Type… (home's
// type filter items grouped by source, plus Clear filter), View… and Sort…
// (the Tasks list), Jump to top,
// Refresh, Mark all read…, Open on desktop and Switch cmux (the filter items only on filtered lists).
// A filter choice is saved (filters_store) before on_filters runs, a view or
// sort choice (task_view_store) before on_task_view runs. Toggles read
// "<name>: On|Off": the menu font has no check or arrow glyphs.
#pragma once

#include <pebble.h>

typedef struct {
  void (*on_filters)(void *context);  // the filters changed: reload page 0
  void (*on_task_view)(void *context); // the Tasks view or sort changed: reload page 0
  void (*on_top)(void *context);      // Jump to top
  void (*on_refresh)(void *context);  // Refresh
  void (*on_mark_all)(void *context); // the mark all read item
  void (*on_open_desktop)(void *context); // the open item
  void (*on_cmux)(void *context);         // the switch item
} ListMenuCallbacks;

// cb must outlive the menu (a static). context is passed back to each.
// with_filters false leaves out Unread only, Humans only and Type… (for
// lists whose routes take no filters: Tasks, Resources). with_task_view adds
// View… and Sort… (the Tasks list only). mark_label names the
// mark all read item ("Mark all read…"); NULL leaves it out. open_label and
// cmux_label name the last two items (Open on desktop, Switch cmux), for the
// highlighted row or the list's resource; NULL leaves each out.
void list_menu_open(const ListMenuCallbacks *cb, void *context, bool with_filters,
                    bool with_task_view, const char *mark_label,
                    const char *open_label, const char *cmux_label);
