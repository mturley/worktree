// A tiny assert runner for the pure C units. Build and run: make -C pebble/test/c
#include <stdio.h>
#include <string.h>

#include "filters.h"
#include "reltime.h"
#include "reqid.h"
#include "rowstore.h"

static int s_failures = 0;
static int s_checks = 0;

#define CHECK(expr)                                                  \
  do {                                                               \
    s_checks++;                                                      \
    if (!(expr)) {                                                   \
      s_failures++;                                                  \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #expr);         \
    }                                                                \
  } while (0)

static void test_rowstore(void) {
  rowstore_reset();
  CHECK(rowstore_count() == 0);
  CHECK(rowstore_set(0, "t0", "s0", 10, 1));
  CHECK(rowstore_set(1, "t1", "s1", 11, 2));
  CHECK(rowstore_set(2, "t2", "s2", 12, 3));
  CHECK(rowstore_count() == 3);
  CHECK(strcmp(rowstore_get(1)->title, "t1") == 0);
  CHECK(strcmp(rowstore_get(1)->sub, "s1") == 0);
  CHECK(rowstore_get(1)->ts == 11 && rowstore_get(1)->flags == 2);
  CHECK(rowstore_get(3) == NULL);

  CHECK(!rowstore_set(100, "x", "y", 0, 0));
  CHECK(rowstore_count() == 3);
  CHECK(!rowstore_full());

  // Replacing frees the old strings (the sanitizers catch a leak).
  CHECK(rowstore_set(1, "replaced", "again", 99, 4));
  CHECK(strcmp(rowstore_get(1)->title, "replaced") == 0);
  CHECK(rowstore_count() == 3);

  CHECK(rowstore_set(99, "last", "", 0, 0));
  CHECK(rowstore_count() == 100);
  CHECK(rowstore_full());

  rowstore_reset();
  CHECK(rowstore_count() == 0);
  CHECK(!rowstore_full());
  CHECK(rowstore_get(0) == NULL);
}

static void rel(int32_t ts, int32_t now, const char *want) {
  char out[16];
  reltime_format(ts, now, out, sizeof(out));
  if (strcmp(out, want) != 0) {
    printf("reltime(%d, %d) = \"%s\", want \"%s\"\n", (int)ts, (int)now, out, want);
  }
  CHECK(strcmp(out, want) == 0);
}

static void test_reltime(void) {
  rel(990, 1000, "now");
  rel(1005, 1000, "now");  // a future ts
  rel(700, 1000, "5m");
  rel(1000 - 3 * 3600, 1000, "3h");
  rel(1000 + 100000 - 2 * 86400, 1000 + 100000, "2d");
  rel(0, 1000, "");
  rel(1709510400, 1709510400 + 10 * 86400, "Mar 4");
  rel(1709510400 + 5 * 86400 + 12 * 3600, 1709510400 + 20 * 86400, "Mar 9");
  rel(1709510400, 1709510400 + 6 * 86400 + 86399, "6d");
  rel(1709510400, 1709510400 + 7 * 86400, "Mar 4");

  char tiny[3];
  reltime_format(1709510400, 1709510400 + 10 * 86400, tiny, sizeof(tiny));
  CHECK(strlen(tiny) == 2);
}

static void test_filters(void) {
  const char *labels[] = {"Comments", "Reviews", "Commits", "CI"};
  char out[64];
  Filters f = {FB_UNREAD_ONLY | FB_HUMANS_ONLY, 1u << 3};
  filters_header("Activity", f, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Activity \xC2\xB7 unread \xC2\xB7 humans \xC2\xB7 CI") == 0);

  Filters none = {0, 0};
  filters_header("Activity", none, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Activity") == 0);

  Filters three = {0, 7};
  filters_header("Activity", three, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Activity \xC2\xB7 3 types") == 0);

  Filters two = {FB_UNREAD_ONLY, 3};
  filters_header("Tasks", two, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Tasks \xC2\xB7 unread \xC2\xB7 Comments \xC2\xB7 Reviews") == 0);

  Filters stray = {0, 1u << 9};  // a bit past n_types is ignored
  filters_header("Activity", stray, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Activity") == 0);

  char small[10];
  filters_header("Activity", f, labels, 4, small, sizeof(small));
  CHECK(strlen(small) < sizeof(small));
}

static void test_reqid(void) {
  uint32_t a = reqid_next();
  uint32_t b = reqid_next();
  CHECK(a != b);
  CHECK(reqid_is_current(b));
  CHECK(!reqid_is_current(a));
  CHECK(!reqid_is_current(0));
}

int main(void) {
  test_rowstore();
  test_reltime();
  test_filters();
  test_reqid();
  printf("%d checks, %d failed\n", s_checks, s_failures);
  return s_failures ? 1 : 0;
}
