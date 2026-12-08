// The Tasks list's view options (the web UI's pins, completed and archived
// toggles, and sort). Pure C: no pebble.h.
#pragma once

#include <stdint.h>

typedef struct {
  uint8_t bits;  // TV_* (proto.h)
  uint8_t sort;  // 0 priority, 1 state, 2 due, 3 updated, 4 custom
} TaskView;

#define TASK_SORT_COUNT 5

// First launch: both pins on, completed and archived off, priority sort.
TaskView task_view_default(void);

// The TASK_VIEW value: bits | sort << TV_SORT_SHIFT.
uint32_t task_view_pack(TaskView v);

// "Priority", "State", "Due date", "Updated", "Custom"; "Priority" for a
// sort past the last.
const char *task_view_sort_label(uint8_t sort);
