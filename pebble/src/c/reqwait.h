// Whether the watch still waits on the current request's answer: comm.c's
// request timeout. A request that is sent starts the wait; every message of
// its answer restarts it, until the message that ends the answer. Pure C: no
// pebble.h.
#pragma once

#include <stdbool.h>
#include <stdint.h>

// Longer than PKJS's own 10 s XHR timeout, so a server that is merely slow
// still answers with its own error first.
#define REQ_TIMEOUT_MS 16000

// What an accepted phone message carries, as far as the wait cares (0 for a
// row, a type filter or a preview's summary: more is coming).
enum {
  ANSWER_ERROR = 1,   // ERR_CODE
  ANSWER_END = 2,     // END_COUNT: a list page's or a preview's last message
  ANSWER_DETAIL = 4,  // DETAIL_TITLE
  ANSWER_TOAST = 8,   // TOAST_TEXT
  ANSWER_HOME = 16,   // the home counts (the type filters after them are extras)
};

typedef enum { WAIT_IGNORE, WAIT_RESTART, WAIT_STOP } WaitStep;

typedef struct {
  bool waiting;
} ReqWait;

// True for a message that ends its request's answer.
bool reqwait_is_last(uint32_t answer);

// A request was sent: wait for its answer.
void reqwait_start(ReqWait *w);

// Nothing to wait for any more (cancelled, timed out, its send failed).
void reqwait_stop(ReqWait *w);

// A message of the current request's answer: WAIT_RESTART when more is
// coming, WAIT_STOP when it was the last, WAIT_IGNORE when nothing waits.
WaitStep reqwait_answer(ReqWait *w, uint32_t answer);
