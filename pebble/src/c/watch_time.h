// The watch's clock for rendering ages: Unix seconds (UTC) and the wearer's
// UTC offset, so a date past a week ("Mar 4") is the local one.
#pragma once

#include <pebble.h>

#include "reltime.h"

// Seconds east of UTC, DST included (struct tm's tm_gmtoff from localtime).
// Without a timezone set, the firmware keeps local time in time() itself and
// the offset is 0, which is the best that can be done then.
static inline int32_t watch_utc_offset(void) {
  time_t t = time(NULL);
  struct tm *lt = localtime(&t);
  return lt ? (int32_t)lt->tm_gmtoff : 0;
}

// reltime_format against the watch's clock, in local time.
static inline void watch_reltime(int32_t ts, char *out, size_t n) {
  int32_t off = watch_utc_offset();
  reltime_format(ts == 0 ? 0 : ts + off, (int32_t)time(NULL) + off, out, n);
}
