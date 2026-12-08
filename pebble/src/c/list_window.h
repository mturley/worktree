// The list windows: Activity, Tasks, Resources and a resource's activity
// (LIST_*) and a task's activity: one window type for all, at most one window
// per kind.
//
// Rows arrive one message at a time into the rowstore, which holds the rows
// of the list last loaded; a list that finds another list's rows there when
// it comes back on screen (Resources, after its resource's activity) loads
// again.
#pragma once

#include <pebble.h>

// Opens a list. For LIST_RESOURCE_ACTIVITY (LIST_TASK_ACTIVITY),
// resource_index is the Resources (Tasks) row it lists and title that row's
// title (the header); both are ignored for the other lists. resource_flags are
// that row's flags (its kind letter and
// RF_CMUX, for the actions on the resource itself).
void list_window_push(uint8_t kind, uint16_t resource_index, const char *title,
                      uint32_t resource_flags);
