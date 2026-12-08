#include "task_view.h"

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
