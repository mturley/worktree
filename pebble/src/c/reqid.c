#include "reqid.h"

static uint32_t s_current;

uint32_t reqid_next(void) {
  s_current++;
  if (s_current == 0) {
    s_current = 1;
  }
  return s_current;
}

void reqid_cancel(void) {
  // Burn an id that no request carries.
  reqid_next();
}

bool reqid_is_current(uint32_t id) {
  return id != 0 && id == s_current;
}

bool list_accepts(uint32_t req_id) {
  return reqid_is_current(req_id);
}
