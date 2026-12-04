#include "task_box.h"

#include "proto.h"

TaskBoxState task_box_state(uint32_t flags) {
  return (TaskBoxState)((flags >> RF_STATE_SHIFT) & 3);
}

uint8_t task_box_priority(uint32_t flags) {
  return (uint8_t)((flags >> RF_PRIO_SHIFT) & 3);
}

uint8_t task_box_color(uint8_t priority, bool highlighted) {
  if (highlighted) {
    return TB_COLOR_WHITE;
  }
  switch (priority) {
    case 3:
      return TB_COLOR_HIGH;
    case 2:
      return TB_COLOR_MEDIUM;
    case 1:
      return TB_COLOR_LOW;
    default:
      return TB_COLOR_NONE;
  }
}
