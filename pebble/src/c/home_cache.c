#include "home_cache.h"

#include <stdio.h>

#include "reltime.h"

#define SEP " \xC2\xB7 "  // " · "

static void put32(uint8_t *p, int32_t v) {
  uint32_t u = (uint32_t)v;
  p[0] = (uint8_t)u;
  p[1] = (uint8_t)(u >> 8);
  p[2] = (uint8_t)(u >> 16);
  p[3] = (uint8_t)(u >> 24);
}

static int32_t get32(const uint8_t *p) {
  uint32_t u = (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
               ((uint32_t)p[3] << 24);
  return (int32_t)u;
}

void home_cache_encode(const HomeCounts *c, uint8_t *buf, size_t n) {
  if (n < HOME_CACHE_SIZE) {
    return;
  }
  buf[0] = HOME_CACHE_VERSION;
  put32(buf + 1, c->act_unread);
  put32(buf + 5, c->tasks_open);
  put32(buf + 9, c->tasks_unread);
  put32(buf + 13, c->res_count);
  put32(buf + 17, c->res_unread);
  put32(buf + 21, c->fetched_at);
}

bool home_cache_decode(const uint8_t *buf, size_t n, HomeCounts *out) {
  if (n != HOME_CACHE_SIZE || buf[0] != HOME_CACHE_VERSION) {
    return false;
  }
  out->act_unread = get32(buf + 1);
  out->tasks_open = get32(buf + 5);
  out->tasks_unread = get32(buf + 9);
  out->res_count = get32(buf + 13);
  out->res_unread = get32(buf + 17);
  out->fetched_at = get32(buf + 21);
  return true;
}

void home_cache_row_text(const HomeCounts *c, int row, char *out, size_t n) {
  if (n == 0) {
    return;
  }
  switch (row) {
    case HOME_ROW_ACTIVITY:
      snprintf(out, n, "%d unread", (int)c->act_unread);
      break;
    case HOME_ROW_TASKS:
      snprintf(out, n, "%d open" SEP "%d new", (int)c->tasks_open, (int)c->tasks_unread);
      break;
    case HOME_ROW_RESOURCES:
      snprintf(out, n, "%d" SEP "%d unread", (int)c->res_count, (int)c->res_unread);
      break;
    default:
      out[0] = '\0';
  }
}

void home_cache_glance_text(const HomeCounts *c, char *out, size_t n) {
  if (n == 0) {
    return;
  }
  snprintf(out, n, "%d unread" SEP "%d tasks", (int)c->act_unread, (int)c->tasks_unread);
}

void home_cache_age_text(const HomeCounts *c, int32_t now, int32_t utc_offset, char *out,
                         size_t n) {
  if (n == 0) {
    return;
  }
  out[0] = '\0';
  if (c->fetched_at == 0) {
    return;
  }
  char age[16];
  reltime_format(c->fetched_at + utc_offset, now + utc_offset, age, sizeof(age));
  snprintf(out, n, "as of %s", age);
}
