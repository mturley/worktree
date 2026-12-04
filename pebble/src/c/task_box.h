// The task checkbox's pure parts: decoding a row's task state and priority
// from its flags (proto.h's RF_STATE_SHIFT / RF_PRIO_SHIFT) and picking its
// colour. No pebble.h; row_draw.c does the drawing.
#pragma once

#include <stdbool.h>
#include <stdint.h>

typedef enum { TB_NONE, TB_NOT_STARTED, TB_IN_PROGRESS, TB_DONE } TaskBoxState;

// GColor.argb bytes, tinted like the web UI's priority colours.
#define TB_COLOR_HIGH 0xF5    // SunsetOrange (255,85,85), near Mantine red-4
#define TB_COLOR_MEDIUM 0xF8  // ChromeYellow, near amber-4
#define TB_COLOR_LOW 0xC6     // CobaltBlue, near blue-8
#define TB_COLOR_NONE 0xC0    // black
#define TB_COLOR_WHITE 0xFF

// TB_NONE for a row that is not a task.
TaskBoxState task_box_state(uint32_t flags);
// 0 none, 1 low, 2 medium, 3 high.
uint8_t task_box_priority(uint32_t flags);
// The box's ARGB8 colour: white on a highlighted row, else by priority.
uint8_t task_box_color(uint8_t priority, bool highlighted);
