// Request ids: the watch drops a phone message whose REQ_ID is not the one it
// is waiting for. Pure C: no pebble.h.
#pragma once

#include <stdbool.h>
#include <stdint.h>

// A fresh id, never 0. Every older id becomes stale.
uint32_t reqid_next(void);

// Makes every id handed out so far stale, for a request nobody waits on any
// more (its window went away).
void reqid_cancel(void);

// True only for the id reqid_next returned last, unless cancelled since.
bool reqid_is_current(uint32_t id);
