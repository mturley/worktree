// Home: Activity, Tasks and Resources with their counts. Shows the cached
// counts at once ("as of 5m" in the header) until fresh ones arrive.
#pragma once

#include <pebble.h>

#define HOME_TYPES_MAX 16

void home_window_push(void);
void home_window_destroy(void);

// The type filter items from the last fresh home, in TF_INDEX order (the
// bit each has in a list request's TYPES). Empty until a home arrives.
uint8_t home_window_type_count(void);
const char *home_window_type_group(uint8_t i);
const char *home_window_type_label(uint8_t i);

// Whether the server said cmux is available, as of the last fresh home.
bool home_window_cmux(void);
