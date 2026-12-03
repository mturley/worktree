#include "reqwait.h"

bool reqwait_is_last(uint32_t answer) {
  return answer != 0;
}

void reqwait_start(ReqWait *w) {
  w->waiting = true;
}

void reqwait_stop(ReqWait *w) {
  w->waiting = false;
}

WaitStep reqwait_answer(ReqWait *w, uint32_t answer) {
  if (!w->waiting) {
    return WAIT_IGNORE;
  }
  if (reqwait_is_last(answer)) {
    w->waiting = false;
    return WAIT_STOP;
  }
  return WAIT_RESTART;
}
