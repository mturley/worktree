#include "rowskip.h"

int rowskip_next(const char *kinds, uint16_t count, int from, int dir) {
  if (dir != 1 && dir != -1) {
    return from;
  }
  for (int i = from + dir; i >= 0 && i < (int)count; i += dir) {
    if (kinds[i] != ROW_KIND_HEADING) {
      return i;
    }
  }
  return from;
}

int rowskip_first(const char *kinds, uint16_t count) {
  for (int i = 0; i < (int)count; i++) {
    if (kinds[i] != ROW_KIND_HEADING) {
      return i;
    }
  }
  return 0;
}
