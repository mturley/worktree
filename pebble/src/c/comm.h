// Talking to the phone. Every request takes a fresh reqid_next(), so the
// answers to anything asked before it are dropped (main.c's inbox handler).
// Answers go to the current receiver: the window on screen sets itself as the
// receiver when it appears.
#pragma once

#include <pebble.h>

typedef struct {
  // A message for the current request that is not an error.
  void (*on_message)(DictionaryIterator *iter);
  // An ERR_CODE answer, or ERR_UNREACHABLE when the request never left the
  // watch. text is the phone's ERR_TEXT ("" when none); copy it to keep it.
  void (*on_error)(int32_t code, const char *text);
} CommReceiver;

// Registers the outbox handlers. Call before app_message_open.
void comm_init(void);

void comm_set_receiver(const CommReceiver *r);
const CommReceiver *comm_receiver(void);

// Asks for the home counts and type filters. False when the request could
// not be queued; the receiver has then been told ERR_UNREACHABLE.
bool comm_request_home(void);

// Reads an integer tuple of any width; false when key is absent or not an
// integer.
bool comm_find_int(DictionaryIterator *iter, uint32_t key, int32_t *out);

// A string tuple's text, or NULL when key is absent or not a string. Valid
// only during the inbox callback.
const char *comm_find_str(DictionaryIterator *iter, uint32_t key);
