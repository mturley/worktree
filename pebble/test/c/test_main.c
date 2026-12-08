// A tiny assert runner for the pure C units. Build and run: make -C pebble/test/c
#include <stdio.h>
#include <string.h>

#include "filters.h"
#include "home_cache.h"
#include "reltime.h"
#include "reqid.h"
#include "reqwait.h"
#include "proto.h"
#include "rowskip.h"
#include "rowstore.h"
#include "task_box.h"
#include "task_view.h"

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
  // An event detail writes back only its unread and can-mark bits; the
  // row's kind and task bit stay.
  CHECK(rowstore_set(2, "t2", "s2", 12, (('P' << 8) | 8 | 2 | 1)));
  CHECK(rowstore_merge_flags(2, 1 | 2, 2));
  CHECK(rowstore_get(2)->flags == (uint32_t)(('P' << 8) | 8 | 2));
  CHECK(!rowstore_merge_flags(50, 1, 1));
  CHECK(strcmp(rowstore_get(1)->title, "replaced") == 0);
  CHECK(rowstore_count() == 3);

  CHECK(rowstore_merge_flags(1, 0xffffffffu, 7) && rowstore_get(1)->flags == 7);
  CHECK(strcmp(rowstore_get(1)->title, "replaced") == 0 && rowstore_get(1)->ts == 99);
  CHECK(!rowstore_merge_flags(3, 1, 1) && !rowstore_merge_flags(500, 1, 1));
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
  Filters d0 = filters_default();
  filters_summary(d0, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Unread") == 0);

  Filters f = {FB_UNREAD_ONLY | FB_HUMANS_ONLY, 1u << 3};
  filters_summary(f, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Unread \xC2\xB7 Humans \xC2\xB7 CI") == 0);

  Filters none = {0, 0};
  filters_summary(none, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "All activity") == 0);

  Filters two = {FB_UNREAD_ONLY | FB_HUMANS_ONLY, 3u << 1};
  filters_summary(two, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Unread \xC2\xB7 Humans \xC2\xB7 Reviews \xC2\xB7 Commits") == 0);

  Filters three = {FB_UNREAD_ONLY | FB_HUMANS_ONLY, 7};
  filters_summary(three, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Unread \xC2\xB7 Humans \xC2\xB7 3 types") == 0);

  Filters types_only = {0, 3};
  filters_summary(types_only, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "Comments \xC2\xB7 Reviews") == 0);

  Filters stray = {0, 1u << 9};  // a bit past n_types is ignored: nothing on
  filters_summary(stray, labels, 4, out, sizeof(out));
  CHECK(strcmp(out, "All activity") == 0);

  char small[10];
  filters_summary(f, labels, 4, small, sizeof(small));
  CHECK(strlen(small) < sizeof(small));
  CHECK(strncmp(small, "Unread \xC2\xB7", 8) == 0);
  filters_summary(f, labels, 4, small, 0);  // nothing to write into: no crash

  // First launch: unread only, nothing else.
  Filters d = filters_default();
  CHECK(d.bits == FB_UNREAD_ONLY);
  CHECK(d.types == 0);

  Filters t = {FB_HUMANS_ONLY, 1u << 1};
  filters_toggle_type(&t, 3);
  CHECK(t.types == ((1u << 1) | (1u << 3)));
  CHECK(t.bits == FB_HUMANS_ONLY);
  filters_toggle_type(&t, 3);
  CHECK(t.types == (1u << 1));
  filters_toggle_type(&t, 32);  // past the mask: ignored
  CHECK(t.types == (1u << 1));
}

static void test_reqid(void) {
  uint32_t a = reqid_next();
  uint32_t b = reqid_next();
  CHECK(a != b);
  CHECK(reqid_is_current(b));
  CHECK(!reqid_is_current(a));
  CHECK(!reqid_is_current(0));

  // A window that goes away cancels its request: its late answer matches nothing.
  uint32_t c = reqid_next();
  reqid_cancel();
  CHECK(!reqid_is_current(c));
  CHECK(reqid_next() != c);

  // A list's rows: after a new request, a row carrying the previous id is
  // rejected, and the new one's accepted.
  uint32_t page0 = reqid_next();
  CHECK(list_accepts(page0));
  uint32_t reload = reqid_next();
  CHECK(!list_accepts(page0));
  CHECK(list_accepts(reload));
  CHECK(!list_accepts(0));
}

static void test_reqwait(void) {
  // The answers that end a request: an error, a list's end, a detail, a
  // toast and the home counts (the type filters after them are extras).
  CHECK(reqwait_is_last(ANSWER_ERROR));
  CHECK(reqwait_is_last(ANSWER_END));
  CHECK(reqwait_is_last(ANSWER_DETAIL));
  CHECK(reqwait_is_last(ANSWER_TOAST));
  CHECK(reqwait_is_last(ANSWER_HOME));
  CHECK(!reqwait_is_last(0));  // a row, a type filter, a preview's summary

  ReqWait w = {0};
  CHECK(reqwait_answer(&w, 0) == WAIT_IGNORE);  // nothing sent
  reqwait_start(&w);
  CHECK(w.waiting);
  CHECK(reqwait_answer(&w, 0) == WAIT_RESTART);  // a row: more to come
  CHECK(reqwait_answer(&w, 0) == WAIT_RESTART);
  CHECK(reqwait_answer(&w, ANSWER_END) == WAIT_STOP);
  CHECK(!w.waiting);
  // The home's type filters arrive after its counts ended the wait: the
  // timeout must not start again for them.
  CHECK(reqwait_answer(&w, 0) == WAIT_IGNORE);

  reqwait_start(&w);
  reqwait_stop(&w);  // cancelled, timed out, or its send failed
  CHECK(reqwait_answer(&w, ANSWER_TOAST) == WAIT_IGNORE);
  CHECK(REQ_TIMEOUT_MS == 16000);
}

static HomeCounts sample_counts(void) {
  HomeCounts c = {.act_unread = 12, .tasks_open = 4, .tasks_unread = 2,
                  .res_count = 9, .res_unread = 3, .fetched_at = 1764800000};
  return c;
}

static void test_home_cache(void) {
  HomeCounts c = sample_counts();
  uint8_t buf[HOME_CACHE_SIZE];
  home_cache_encode(&c, buf, sizeof(buf));
  CHECK(buf[0] == 1);

  HomeCounts out = {0};
  CHECK(home_cache_decode(buf, sizeof(buf), &out));
  CHECK(out.act_unread == 12 && out.tasks_open == 4 && out.tasks_unread == 2);
  CHECK(out.res_count == 9 && out.res_unread == 3 && out.fetched_at == 1764800000);

  // Negative and large values survive (two's complement, little-endian).
  HomeCounts big = {.act_unread = -1, .tasks_open = 0x7fffffff, .fetched_at = -5};
  home_cache_encode(&big, buf, sizeof(buf));
  CHECK(home_cache_decode(buf, sizeof(buf), &out));
  CHECK(out.act_unread == -1 && out.tasks_open == 0x7fffffff && out.fetched_at == -5);

  // A future layout is not misread.
  home_cache_encode(&c, buf, sizeof(buf));
  buf[0] = 2;
  CHECK(!home_cache_decode(buf, sizeof(buf), &out));

  // Short (or long) blobs are refused.
  home_cache_encode(&c, buf, sizeof(buf));
  CHECK(!home_cache_decode(buf, sizeof(buf) - 1, &out));
  CHECK(!home_cache_decode(buf, 0, &out));
  uint8_t longer[HOME_CACHE_SIZE + 1] = {0};
  memcpy(longer, buf, sizeof(buf));
  CHECK(!home_cache_decode(longer, sizeof(longer), &out));

  // Encoding into a buffer too small writes nothing.
  uint8_t small[4] = {9, 9, 9, 9};
  home_cache_encode(&c, small, sizeof(small));
  CHECK(small[0] == 9);
}

static void test_home_texts(void) {
  HomeCounts c = sample_counts();
  char out[48];
  home_cache_row_text(&c, HOME_ROW_ACTIVITY, out, sizeof(out));
  CHECK(strcmp(out, "12 unread") == 0);
  home_cache_row_text(&c, HOME_ROW_TASKS, out, sizeof(out));
  CHECK(strcmp(out, "4 open \xC2\xB7 2 new") == 0);
  home_cache_row_text(&c, HOME_ROW_RESOURCES, out, sizeof(out));
  CHECK(strcmp(out, "9 \xC2\xB7 3 unread") == 0);
  home_cache_row_text(&c, 7, out, sizeof(out));
  CHECK(strcmp(out, "") == 0);

  // The cached counts' age, as the home header shows it.
  home_cache_age_text(&c, c.fetched_at + 30, 0, out, sizeof(out));
  CHECK(strcmp(out, "as of now") == 0);
  home_cache_age_text(&c, c.fetched_at + 5 * 60, 0, out, sizeof(out));
  CHECK(strcmp(out, "as of 5m") == 0);
  home_cache_age_text(&c, c.fetched_at + 3 * 86400, 0, out, sizeof(out));
  CHECK(strcmp(out, "as of 3d") == 0);
  // Past a week it is a date, on the wearer's side of midnight: 2025-12-03 22:13 UTC is
  // Dec 4 at UTC+2.
  home_cache_age_text(&c, c.fetched_at + 30 * 86400, 0, out, sizeof(out));
  CHECK(strcmp(out, "as of Dec 3") == 0);
  home_cache_age_text(&c, c.fetched_at + 30 * 86400, 2 * 3600, out, sizeof(out));
  CHECK(strcmp(out, "as of Dec 4") == 0);
  HomeCounts never = {0};
  home_cache_age_text(&never, 100, 0, out, sizeof(out));
  CHECK(strcmp(out, "") == 0);

  char tiny[6];
  home_cache_row_text(&c, HOME_ROW_TASKS, tiny, sizeof(tiny));
  CHECK(strlen(tiny) < sizeof(tiny));
}

static void test_task_box(void) {
  CHECK(RF_STATE_SHIFT == 16 && RF_PRIO_SHIFT == 18);
  for (uint32_t st = 0; st < 4; st++) {
    for (uint32_t pr = 0; pr < 4; pr++) {
      uint32_t f = ('T' << RF_KIND_SHIFT) | RF_TASK | (st << 16) | (pr << 18);
      CHECK(task_box_state(f) == (TaskBoxState)st);
      CHECK(task_box_priority(f) == pr);
    }
  }
  CHECK(task_box_state((3u << 16) | (3u << 18)) == TB_DONE);
  CHECK(task_box_state(2u << 16) == TB_IN_PROGRESS);
  CHECK(task_box_state(1u << 16) == TB_NOT_STARTED);
  // A non-task row (kind P, unread) has no state bits.
  CHECK(task_box_state(('P' << RF_KIND_SHIFT) | RF_UNREAD) == TB_NONE);
  CHECK(task_box_priority(('P' << RF_KIND_SHIFT) | RF_UNREAD) == 0);
  CHECK(task_box_color(3, false) == TB_COLOR_HIGH);
  CHECK(task_box_color(2, false) == TB_COLOR_MEDIUM);
  CHECK(task_box_color(1, false) == TB_COLOR_LOW);
  CHECK(task_box_color(0, false) == TB_COLOR_NONE);
  for (uint8_t pr = 0; pr < 4; pr++) {
    CHECK(task_box_color(pr, true) == 0xFF);
  }
}

static void test_task_view(void) {
  TaskView d = task_view_default();
  CHECK(d.bits == (TV_PIN_IN_PROGRESS | TV_PIN_STARRED));
  CHECK(d.sort == 0);
  CHECK(task_view_pack(d) == 3);
  TaskView v = {.bits = TV_PIN_STARRED | TV_SHOW_COMPLETED | TV_INCLUDE_ARCHIVED, .sort = 2};
  CHECK(task_view_pack(v) == (0x0e | (2u << 8)));
  CHECK(strcmp(task_view_sort_label(0), "Priority") == 0);
  CHECK(strcmp(task_view_sort_label(1), "State") == 0);
  CHECK(strcmp(task_view_sort_label(2), "Due date") == 0);
  CHECK(strcmp(task_view_sort_label(3), "Updated") == 0);
  CHECK(strcmp(task_view_sort_label(4), "Custom") == 0);
  CHECK(strcmp(task_view_sort_label(5), "Priority") == 0);
}

static void test_task_view_summary(void) {
  char out[96];
  task_view_summary(task_view_default(), out, sizeof(out));
  CHECK(strcmp(out, "Priority \xC2\xB7 Pinned: in progress, starred") == 0);

  TaskView due = {.bits = TV_SHOW_COMPLETED | TV_INCLUDE_ARCHIVED, .sort = 2};
  task_view_summary(due, out, sizeof(out));
  CHECK(strcmp(out, "Due date \xC2\xB7 +completed, archived") == 0);

  TaskView star = {.bits = TV_PIN_STARRED | TV_SHOW_COMPLETED, .sort = 1};
  task_view_summary(star, out, sizeof(out));
  CHECK(strcmp(out, "State \xC2\xB7 Pinned: starred \xC2\xB7 +completed") == 0);

  TaskView plain = {.bits = 0, .sort = 4};
  task_view_summary(plain, out, sizeof(out));
  CHECK(strcmp(out, "Custom") == 0);

  // Archived gates only done tasks: without completed it says nothing.
  TaskView arch = {.bits = TV_PIN_IN_PROGRESS | TV_INCLUDE_ARCHIVED, .sort = 3};
  task_view_summary(arch, out, sizeof(out));
  CHECK(strcmp(out, "Updated \xC2\xB7 Pinned: in progress") == 0);

  char small[8];
  task_view_summary(task_view_default(), small, sizeof(small));
  CHECK(strlen(small) < sizeof(small));
  task_view_summary(task_view_default(), small, 0);
}

static void test_rowskip(void) {
  const char *k = "HTTHT";
  CHECK(rowskip_first(k, 5) == 1);
  CHECK(rowskip_next(k, 5, 2, 1) == 4);
  CHECK(rowskip_next(k, 5, 1, -1) == 1);
  CHECK(rowskip_next(k, 5, 4, -1) == 2);
  CHECK(rowskip_next(k, 5, 4, 1) == 4);
  CHECK(rowskip_next("TTT", 3, 0, 1) == 1);
  CHECK(rowskip_next("TTT", 3, 1, -1) == 0);
  CHECK(rowskip_next("TTT", 3, 2, 1) == 2);
  CHECK(rowskip_first("TTT", 3) == 0);
  CHECK(rowskip_first("HH", 2) == 0);
  CHECK(rowskip_first("", 0) == 0);
  CHECK(rowskip_next("HHT", 3, 2, -1) == 2);
}

int main(void) {
  test_rowstore();
  test_reltime();
  test_filters();
  test_reqid();
  test_reqwait();
  test_home_cache();
  test_home_texts();
  test_task_box();
  test_task_view();
  test_task_view_summary();
  test_rowskip();
  printf("%d checks, %d failed\n", s_checks, s_failures);
  return s_failures ? 1 : 0;
}
