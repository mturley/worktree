#include "filters.h"

#include <stdio.h>
#include <string.h>

#define SEP " \xC2\xB7 "  // " · "

static void append(char *out, size_t n, const char *s) {
  size_t len = strlen(out);
  if (len + 1 >= n) {
    return;
  }
  snprintf(out + len, n - len, "%s", s);
}

Filters filters_default(void) {
  Filters f = {FB_UNREAD_ONLY, 0};
  return f;
}

void filters_toggle_type(Filters *f, uint8_t i) {
  if (i < 32) {
    f->types ^= 1u << i;
  }
}

void filters_header(const char *list_name, Filters f, const char *const *type_labels,
                    uint8_t n_types, char *out, size_t n) {
  if (n == 0) {
    return;
  }
  out[0] = '\0';
  append(out, n, list_name);
  if (f.bits & FB_UNREAD_ONLY) {
    append(out, n, SEP "unread");
  }
  if (f.bits & FB_HUMANS_ONLY) {
    append(out, n, SEP "humans");
  }
  int selected = 0;
  for (uint8_t i = 0; i < n_types && i < 32; i++) {
    if (f.types & (1u << i)) {
      selected++;
    }
  }
  if (selected > 2) {
    char buf[32];
    snprintf(buf, sizeof(buf), SEP "%d types", selected);
    append(out, n, buf);
    return;
  }
  for (uint8_t i = 0; i < n_types && i < 32; i++) {
    if (f.types & (1u << i)) {
      append(out, n, SEP);
      append(out, n, type_labels[i]);
    }
  }
}
