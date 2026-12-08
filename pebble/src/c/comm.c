#include "comm.h"

#include "proto.h"
#include "reqid.h"
#include "reqwait.h"

// A request as data, so it can wait in the pending slot. A request kind adds
// its parameters as integer key/value pairs (lists: LIST, FILTERS, ...).
#define COMM_PARAMS_MAX 6

typedef struct {
  uint32_t key;
  int32_t value;
} CommParam;

typedef struct {
  const CommReceiver *from;
  uint8_t req;
  uint8_t n_params;
  CommParam params[COMM_PARAMS_MAX];
} CommRequest;

static const CommReceiver *s_current;  // who the current REQ_ID belongs to
static CommRequest s_pending;
static bool s_has_pending;
// The request timeout: a lost answer (a failed send on the phone, Bluetooth
// gone after the request left) must not leave "Loading…" forever.
static ReqWait s_wait;
static AppTimer *s_timer;

const CommReceiver *comm_current_receiver(void) {
  return s_current;
}

bool comm_waiting(const CommReceiver *r) {
  return r && (s_current == r || (s_has_pending && s_pending.from == r));
}

static void tell_unreachable(const CommReceiver *r) {
  if (r && r->on_error) {
    r->on_error(ERR_UNREACHABLE, "");
  }
}

static void stop_timer(void) {
  reqwait_stop(&s_wait);
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
}

// The current request's answer stopped coming: it is stale from now on, and
// its receiver hears ERR_UNREACHABLE (after the cancel, so a request it makes
// in its on_error is not the one cancelled).
static void timed_out(void *context) {
  s_timer = NULL;
  reqwait_stop(&s_wait);
  const CommReceiver *r = s_current;
  APP_LOG(APP_LOG_LEVEL_WARNING, "request timed out");
  reqid_cancel();
  s_current = NULL;
  tell_unreachable(r);
}

static void restart_timer(void) {
  if (s_timer) {
    app_timer_cancel(s_timer);
  }
  s_timer = app_timer_register(REQ_TIMEOUT_MS, timed_out, NULL);
}

// The current request is no longer waited on (cancelled, or its send failed).
static void drop_current(void) {
  reqid_cancel();
  s_current = NULL;
  stop_timer();
}

void comm_answered(uint32_t answer) {
  switch (reqwait_answer(&s_wait, answer)) {
    case WAIT_RESTART:
      restart_timer();
      break;
    case WAIT_STOP:
      stop_timer();
      break;
    default:
      break;
  }
}

bool comm_find_int(DictionaryIterator *iter, uint32_t key, int32_t *out) {
  Tuple *t = dict_find(iter, key);
  if (!t) {
    return false;
  }
  bool is_signed = t->type == TUPLE_INT;
  if (!is_signed && t->type != TUPLE_UINT) {
    return false;
  }
  switch (t->length) {
    case 1:
      *out = is_signed ? t->value->int8 : t->value->uint8;
      return true;
    case 2:
      *out = is_signed ? t->value->int16 : t->value->uint16;
      return true;
    case 4:
      *out = is_signed ? t->value->int32 : (int32_t)t->value->uint32;
      return true;
    default:
      return false;
  }
}

const char *comm_find_str(DictionaryIterator *iter, uint32_t key) {
  Tuple *t = dict_find(iter, key);
  return t && t->type == TUPLE_CSTRING ? t->value->cstring : NULL;
}

typedef enum { SENT, BUSY, FAILED } SendResult;

// Puts r in the outbox. Only once the outbox is ours does r take a REQ_ID
// (and so make older answers stale).
static SendResult try_send(const CommRequest *r) {
  DictionaryIterator *iter;
  AppMessageResult res = app_message_outbox_begin(&iter);
  if (res == APP_MSG_BUSY) {
    return BUSY;
  }
  if (res != APP_MSG_OK) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "outbox_begin: %d", (int)res);
    return FAILED;
  }
  uint32_t id = reqid_next();
  s_current = r->from;
  dict_write_uint8(iter, MESSAGE_KEY_REQ, r->req);
  dict_write_uint32(iter, MESSAGE_KEY_REQ_ID, id);
  for (uint8_t i = 0; i < r->n_params; i++) {
    dict_write_int32(iter, r->params[i].key, r->params[i].value);
  }
  res = app_message_outbox_send();
  if (res != APP_MSG_OK) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "outbox_send: %d", (int)res);
    // The id this request took is carried by nothing.
    drop_current();
    return res == APP_MSG_BUSY ? BUSY : FAILED;
  }
  reqwait_start(&s_wait);
  restart_timer();
  return SENT;
}

// Sends r now, or keeps it as the pending request while the outbox is busy.
static bool comm_request(const CommRequest *r) {
  switch (try_send(r)) {
    case SENT:
      s_has_pending = false;
      return true;
    case BUSY: {
      // Another receiver's pending request that r replaces will never be
      // sent: it is told, not left waiting.
      const CommReceiver *stranded =
          s_has_pending && s_pending.from != r->from ? s_pending.from : NULL;
      s_pending = *r;
      s_has_pending = true;
      // r's receiver no longer wants its earlier request's answers (a list
      // that reloads must not take the old rows), so they go stale now, not
      // only once r is sent.
      if (s_current == r->from) {
        drop_current();
      }
      tell_unreachable(stranded);
      return true;
    }
    default:
      tell_unreachable(r->from);
      return false;
  }
}

static void send_pending(void) {
  if (!s_has_pending) {
    return;
  }
  CommRequest r = s_pending;
  s_has_pending = false;
  comm_request(&r);
}

static void outbox_sent(DictionaryIterator *iter, void *context) {
  send_pending();
}

// A failed send matters only while it is still the request being waited on.
// Its receiver is told, unless it already asked again (its newer request is
// the pending one, sent now).
static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  int32_t id;
  const CommReceiver *failed = NULL;
  APP_LOG(APP_LOG_LEVEL_WARNING, "send failed: %d", (int)reason);
  if (comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) && reqid_is_current((uint32_t)id)) {
    failed = s_current;
    drop_current();
    if (s_has_pending && s_pending.from == failed) {
      failed = NULL;
    }
  }
  send_pending();
  tell_unreachable(failed);
}

void comm_init(void) {
  app_message_register_outbox_sent(outbox_sent);
  app_message_register_outbox_failed(outbox_failed);
}

void comm_cancel(const CommReceiver *from) {
  if (s_has_pending && s_pending.from == from) {
    s_has_pending = false;
  }
  if (s_current == from) {
    drop_current();
  }
}

bool comm_request_home(const CommReceiver *from) {
  CommRequest r = {.from = from, .req = REQ_HOME};
  return comm_request(&r);
}

bool comm_request_list(const CommReceiver *from, uint8_t list_kind, Filters f, TaskView view,
                       uint16_t page, uint16_t index) {
  CommRequest r = {
      .from = from,
      .req = REQ_LIST,
      .n_params = 5,
      .params = {
          {MESSAGE_KEY_LIST, list_kind},
          {MESSAGE_KEY_FILTERS, (int32_t)f.bits},
          {MESSAGE_KEY_TYPES, (int32_t)f.types},
          {MESSAGE_KEY_PAGE, page},
          {MESSAGE_KEY_INDEX, index},
      },
  };
  if (list_kind == LIST_TASKS) {
    r.params[r.n_params++] = (CommParam){MESSAGE_KEY_TASK_VIEW, (int32_t)task_view_pack(view)};
  }
  return comm_request(&r);
}

bool comm_request_detail(const CommReceiver *from, uint8_t list_kind, uint16_t index) {
  CommRequest r = {
      .from = from,
      .req = REQ_DETAIL,
      .n_params = 2,
      .params = {{MESSAGE_KEY_LIST, list_kind}, {MESSAGE_KEY_INDEX, index}},
  };
  return comm_request(&r);
}

bool comm_request_action(const CommReceiver *from, uint8_t list_kind, int32_t index,
                         uint8_t action) {
  CommRequest r = {
      .from = from,
      .req = REQ_ACTION,
      .n_params = 3,
      .params = {{MESSAGE_KEY_LIST, list_kind},
                 {MESSAGE_KEY_INDEX, index},
                 {MESSAGE_KEY_ACTION, action}},
  };
  return comm_request(&r);
}

bool comm_request_logout(const CommReceiver *from) {
  CommRequest r = {.from = from, .req = REQ_LOGOUT};
  return comm_request(&r);
}

bool comm_request_undo(const CommReceiver *from) {
  CommRequest r = {.from = from, .req = REQ_UNDO};
  return comm_request(&r);
}

bool comm_request_undo_preview(const CommReceiver *from) {
  CommRequest r = {.from = from, .req = REQ_UNDO_PREVIEW};
  return comm_request(&r);
}

bool comm_request_preview(const CommReceiver *from, uint8_t list_kind, int32_t index, Filters f) {
  CommRequest r = {
      .from = from,
      .req = REQ_PREVIEW,
      .n_params = 4,
      .params = {{MESSAGE_KEY_LIST, list_kind},
                 {MESSAGE_KEY_INDEX, index},
                 {MESSAGE_KEY_FILTERS, (int32_t)f.bits},
                 {MESSAGE_KEY_TYPES, (int32_t)f.types}},
  };
  return comm_request(&r);
}

bool comm_request_confirm(const CommReceiver *from) {
  CommRequest r = {.from = from, .req = REQ_CONFIRM};
  return comm_request(&r);
}
