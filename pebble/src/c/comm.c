#include "comm.h"

#include "proto.h"
#include "reqid.h"

static const CommReceiver *s_receiver;

void comm_set_receiver(const CommReceiver *r) {
  s_receiver = r;
}

const CommReceiver *comm_receiver(void) {
  return s_receiver;
}

static void unreachable(void) {
  if (s_receiver && s_receiver->on_error) {
    s_receiver->on_error(ERR_UNREACHABLE, "");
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

// A failed send matters only while it is still the request being waited on.
static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  int32_t id;
  APP_LOG(APP_LOG_LEVEL_WARNING, "send failed: %d", (int)reason);
  if (comm_find_int(iter, MESSAGE_KEY_REQ_ID, &id) && reqid_is_current((uint32_t)id)) {
    unreachable();
  }
}

void comm_init(void) {
  app_message_register_outbox_failed(outbox_failed);
}

// Starts a request of kind req with a fresh REQ_ID. Parameters are written
// by the caller into *iter before comm_send.
static bool comm_begin(uint8_t req, DictionaryIterator **iter) {
  uint32_t id = reqid_next();
  AppMessageResult r = app_message_outbox_begin(iter);
  if (r != APP_MSG_OK) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "outbox_begin: %d", (int)r);
    return false;
  }
  dict_write_uint8(*iter, MESSAGE_KEY_REQ, req);
  dict_write_uint32(*iter, MESSAGE_KEY_REQ_ID, id);
  return true;
}

static bool comm_send(void) {
  AppMessageResult r = app_message_outbox_send();
  if (r != APP_MSG_OK) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "outbox_send: %d", (int)r);
    return false;
  }
  return true;
}

bool comm_request_home(void) {
  DictionaryIterator *iter;
  if (!comm_begin(REQ_HOME, &iter) || !comm_send()) {
    unreachable();
    return false;
  }
  return true;
}
