// Relative ages for list rows. Pure C: no pebble.h.
#pragma once

#include <stddef.h>
#include <stdint.h>

// "now" (under 60 s, and for a future ts), "5m", "3h", "2d" (under 7 days),
// else "Mar 4" (the UTC date). ts == 0 gives "". Always NUL-terminates when n > 0.
void reltime_format(int32_t ts, int32_t now, char *out, size_t n);
