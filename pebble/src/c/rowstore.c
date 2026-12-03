#include "rowstore.h"

#include <stdlib.h>
#include <string.h>

static Row s_rows[ROWSTORE_MAX];
static uint16_t s_count;

static char *copy(const char *s) {
  size_t n = strlen(s ? s : "") + 1;
  char *p = malloc(n);
  if (p) {
    memcpy(p, s ? s : "", n);
  }
  return p;
}

static void free_row(Row *r) {
  free(r->title);
  free(r->sub);
  r->title = NULL;
  r->sub = NULL;
}

void rowstore_reset(void) {
  for (uint16_t i = 0; i < s_count; i++) {
    free_row(&s_rows[i]);
  }
  memset(s_rows, 0, sizeof(s_rows));
  s_count = 0;
}

bool rowstore_set(uint16_t index, const char *title, const char *sub, int32_t ts, uint32_t flags) {
  if (index >= ROWSTORE_MAX) {
    return false;
  }
  char *t = copy(title);
  char *s = copy(sub);
  if (!t || !s) {
    free(t);
    free(s);
    return false;
  }
  free_row(&s_rows[index]);
  s_rows[index].title = t;
  s_rows[index].sub = s;
  s_rows[index].ts = ts;
  s_rows[index].flags = flags;
  if (index >= s_count) {
    s_count = index + 1;
  }
  return true;
}

uint16_t rowstore_count(void) {
  return s_count;
}

const Row *rowstore_get(uint16_t index) {
  if (index >= s_count || !s_rows[index].title) {
    return NULL;
  }
  return &s_rows[index];
}

bool rowstore_full(void) {
  return s_count >= ROWSTORE_MAX;
}

bool rowstore_merge_flags(uint16_t index, uint32_t mask, uint32_t flags) {
  if (index >= s_count || !s_rows[index].title) {
    return false;
  }
  s_rows[index].flags = (s_rows[index].flags & ~mask) | (flags & mask);
  return true;
}
