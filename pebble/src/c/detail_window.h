// The detail window: an event or a task, opened from row `index` of a list
// (Activity, Tasks or a resource's activity). A scrolling title, "sub · age"
// and body; on an event Select toggles read/unread.
#pragma once

#include <pebble.h>

// list_kind and index name the row in the rowstore (and in the phone's copy
// of it); ts is that row's time, for the age. Does nothing when one is open.
void detail_window_push(uint8_t list_kind, uint16_t index, int32_t ts);
