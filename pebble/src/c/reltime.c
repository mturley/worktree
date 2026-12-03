#include "reltime.h"

#include <stdio.h>

static const char *const MONTHS[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                     "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};

// Days since 1970-01-01 to month (0-11) and day (1-31): Howard Hinnant's
// civil_from_days, so no strftime or locale is needed.
static void civil(int32_t days, int *month, int *day) {
  int32_t z = days + 719468;
  int32_t era = (z >= 0 ? z : z - 146096) / 146097;
  int32_t doe = z - era * 146097;
  int32_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  int32_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  int32_t mp = (5 * doy + 2) / 153;
  *day = (int)(doy - (153 * mp + 2) / 5 + 1);
  *month = (int)(mp < 10 ? mp + 2 : mp - 10);
}

void reltime_format(int32_t ts, int32_t now, char *out, size_t n) {
  if (n == 0) {
    return;
  }
  if (ts == 0) {
    out[0] = '\0';
    return;
  }
  int32_t age = now - ts;
  if (age < 60) {
    snprintf(out, n, "now");
  } else if (age < 3600) {
    snprintf(out, n, "%dm", (int)(age / 60));
  } else if (age < 86400) {
    snprintf(out, n, "%dh", (int)(age / 3600));
  } else if (age < 7 * 86400) {
    snprintf(out, n, "%dd", (int)(age / 86400));
  } else {
    int month, day;
    civil(ts >= 0 ? ts / 86400 : -((-ts + 86399) / 86400), &month, &day);
    snprintf(out, n, "%s %d", MONTHS[month], day);
  }
}
