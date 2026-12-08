// Moving a list's selection past heading rows (kind letter 'H'), which are
// never selected. kinds[i] is row i's kind letter. Pure C: no pebble.h.
#pragma once

#include <stdint.h>

#define ROW_KIND_HEADING 'H'

// The nearest index from `from` in dir (+1 or -1), excluding from itself,
// whose kind is not a heading; from when there is none.
int rowskip_next(const char *kinds, uint16_t count, int from, int dir);

// The first row that is not a heading, or 0 when there is none.
int rowskip_first(const char *kinds, uint16_t count);
