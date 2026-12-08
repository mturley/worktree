// The list header that summarises the active filters. Pure C: no pebble.h.
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "proto.h"

typedef struct {
  uint32_t bits;   // FB_*
  uint32_t types;  // bit i = type filter item i
} Filters;

// The filters on first launch: unread only, no type filter.
Filters filters_default(void);

// Flips type filter item i's bit; i past the 32-bit mask is ignored.
void filters_toggle_type(Filters *f, uint8_t i);

// The settings bar's text for the activity lists: "Unread · Humans · CI". One
// or two types are named in index order; more give "3 types". Type bits at or
// past n_types are ignored. "All activity" when nothing is on. Always
// NUL-terminates when n > 0, cutting if it must.
void filters_summary(Filters f, const char *const *type_labels, uint8_t n_types, char *out,
                     size_t n);
