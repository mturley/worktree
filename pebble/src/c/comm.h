// Talking to the phone.
//
// A request names the receiver that asked (a window's CommReceiver). It gets
// its REQ_ID only when it actually goes into the outbox; main.c's inbox then
// delivers an answer only if it carries the current REQ_ID, and only to that
// receiver. While the outbox is busy with an earlier message, the newest
// request waits in a one-slot pending buffer (a newer one replaces it) and is
// sent from the outbox sent/failed callbacks. A receiver that asks again has
// moved on: its earlier request's answers are stale from then on, even while
// the new one waits for the outbox.
//
// A request that is sent starts a 16 s timeout (reqwait.h), restarted by
// every message of its answer until the one that ends it; when it runs out
// the request goes stale and its receiver gets ERR_UNREACHABLE. A receiver
// whose pending request another receiver's replaced, or whose send failed,
// gets ERR_UNREACHABLE too: nothing is left waiting on an answer that cannot
// come. (A receiver whose sent request another one's displaced is not told:
// a window learns it on appear and asks again.)
//
// A window cancels its request when it goes away for good (its unload; not
// disappear, which also fires under an ActionMenu), so a late answer can't
// reach the window underneath.
#pragma once

#include <pebble.h>

#include "filters.h"
#include "task_view.h"

typedef struct {
  // A message for the receiver's current request that is not an error.
  void (*on_message)(DictionaryIterator *iter);
  // An ERR_CODE answer, or ERR_UNREACHABLE when the request could not be
  // sent. text is the phone's ERR_TEXT ("" when none); copy it to keep it.
  void (*on_error)(int32_t code, const char *text);
} CommReceiver;

// Registers the outbox handlers. Call before app_message_open.
void comm_init(void);

// Asks for the home counts and type filters. False when the request could
// not be sent; from's on_error has then been told ERR_UNREACHABLE.
bool comm_request_home(const CommReceiver *from);

// Asks for one page of a list (LIST_*): page 0 is the first, and page n
// continues where page n-1 ended. index is the Resources row (or the Tasks
// row) whose activity LIST_RESOURCE_ACTIVITY (LIST_TASK_ACTIVITY) lists
// (ignored for the other lists). view is sent for LIST_TASKS only.
bool comm_request_list(const CommReceiver *from, uint8_t list_kind, Filters f, TaskView view,
                       uint16_t page, uint16_t index);

// Asks for the detail of row `index` of list `list_kind` (the phone remembers
// the rows it sent; the watch never holds an id).
bool comm_request_detail(const CommReceiver *from, uint8_t list_kind, uint16_t index);

// Asks the phone to do ACT_* to row `index` of list `list_kind`. For ACT_OPEN_DESKTOP
// and ACT_CMUX, index -1 on LIST_RESOURCE_ACTIVITY names the resource that
// list is about. The answer is a toast (TOAST_TEXT).
bool comm_request_action(const CommReceiver *from, uint8_t list_kind, int32_t index,
                         uint8_t action);

// Asks the phone to forget the login. The answer is ERR_NOT_CONFIGURED.
bool comm_request_logout(const CommReceiver *from);

// Asks the phone to undo the newest mark. Its answer is a toast (TOAST_TEXT).
bool comm_request_undo(const CommReceiver *from);

// Asks what undoing the newest mark would change. The answer is as a
// preview's (CONFIRM_* with CONFIRM_TITLE, rows, an end), or a toast when
// there is nothing (left) to undo. The phone refuses REQ_UNDO without it.
bool comm_request_undo_preview(const CommReceiver *from);

// Asks what a mark all read would mark for a screen: list_kind 0 is Home,
// index >= 0 a row of list_kind (an event or task detail, or the Resources
// list's selected resource) and index < 0 the list itself with filters f.
// The answer is a toast (nothing to mark), or CONFIRM_* then the rows then
// an end.
bool comm_request_preview(const CommReceiver *from, uint8_t list_kind, int32_t index, Filters f);

// Marks what the newest preview listed. Its answer is a toast, carrying
// CONFIRM_TOTAL (how many were marked) when the server marked.
bool comm_request_confirm(const CommReceiver *from);

// Drops from's pending request and makes its in-flight one stale.
void comm_cancel(const CommReceiver *from);

// The receiver whose request carries the current REQ_ID, or NULL.
const CommReceiver *comm_current_receiver(void);

// True while r's request is the current one or the pending one.
bool comm_waiting(const CommReceiver *r);

// The inbox accepted a message for the current request: answer is its
// ANSWER_* bits (reqwait.h; 0 when more follows). Call before the receiver
// sees it, so a request the receiver makes then keeps its own timeout.
void comm_answered(uint32_t answer);

// Reads an integer tuple of any width; false when key is absent or not an
// integer.
bool comm_find_int(DictionaryIterator *iter, uint32_t key, int32_t *out);

// A string tuple's text, or NULL when key is absent or not a string. Valid
// only during the inbox callback.
const char *comm_find_str(DictionaryIterator *iter, uint32_t key);
