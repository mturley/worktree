#include "comm.h"

#include "proto.h"
#include "reqid.h"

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

const CommReceiver *comm_current_receiver(void) {
  return s_current;
}

static void tell_unreachable(const CommReceiver *r) {
  if (r && r->on_error) {
    r->on_error(ERR_UNREACHABLE, "");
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
    return res == APP_MSG_BUSY ? BUSY : FAILED;
  }
  return SENT;
}

// Sends r now, or keeps it as the pending request while the outbox is busy.
static bool comm_request(const CommRequest *r) {
  switch (try_send(r)) {
    case SENT:
      s_has_pending = false;
      return true;
    case BUSY:
      s_pending = *r;
      s_has_pending = true;
      // r's receiver no longer wants its earlier request's answers (a list
      // that reloads must not take the old rows), so they go stale now, not
      // only once r is sent.
      if (s_current == r->from) {
        reqid_cancel();
        s_current = NULL;
      }
      return true;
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
static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  int32_t id;
  APP_LOG(APP_LOG_LEVEL_WARNING, "send failed: %d", (int)reason);
  if (!s_has_pending && comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) &&
      reqid_is_current((uint32_t)id)) {
    tell_unreachable(s_current);
  }
  send_pending();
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
    reqid_cancel();
    s_current = NULL;
  }
}

bool comm_request_home(const CommReceiver *from) {
  CommRequest r = {.from = from, .req = REQ_HOME};
  return comm_request(&r);
}

bool comm_request_list(const CommReceiver *from, uint8_t list_kind, Filters f, uint16_t page,
                       uint16_t resource_index) {
  CommRequest r = {
      .from = from,
      .req = REQ_LIST,
      .n_params = 5,
      .params = {
          {MESSAGE_KEY_LIST, list_kind},
          {MESSAGE_KEY_FILTERS, (int32_t)f.bits},
          {MESSAGE_KEY_TYPES, (int32_t)f.types},
          {MESSAGE_KEY_PAGE, page},
          {MESSAGE_KEY_INDEX, resource_index},
      },
  };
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
