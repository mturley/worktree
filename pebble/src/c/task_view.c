#include "task_view.h"

#include <stdio.h>

#include "proto.h"

TaskView task_view_default(void) {
  return (TaskView){.bits = TV_PIN_IN_PROGRESS | TV_PIN_STARRED, .sort = 0};
}

uint32_t task_view_pack(TaskView v) {
  return (uint32_t)v.bits | ((uint32_t)v.sort << TV_SORT_SHIFT);
}

const char *task_view_sort_label(uint8_t sort) {
  static const char *const LABELS[TASK_SORT_COUNT] = {"Priority", "State", "Due date", "Updated",
                                                      "Custom"};
  return sort < TASK_SORT_COUNT ? LABELS[sort] : LABELS[0];
}

void task_view_summary(TaskView v, char *out, size_t n) {
  if (n == 0) {
    return;
  }
  const char *pins = (v.bits & TV_PIN_IN_PROGRESS)
                         ? ((v.bits & TV_PIN_STARRED) ? " \xC2\xB7 Pinned: in progress, starred"
                                                      : " \xC2\xB7 Pinned: in progress")
                         : ((v.bits & TV_PIN_STARRED) ? " \xC2\xB7 Pinned: starred" : "");
  const char *done = !(v.bits & TV_SHOW_COMPLETED)
                         ? ""
                         : ((v.bits & TV_INCLUDE_ARCHIVED) ? " \xC2\xB7 +completed, archived"
                                                           : " \xC2\xB7 +completed");
  snprintf(out, n, "%s%s%s", task_view_sort_label(v.sort), pins, done);
}
