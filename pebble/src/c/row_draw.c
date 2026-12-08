#include "row_draw.h"

#include "proto.h"
#include "rowskip.h"
#include "task_box.h"
#include "watch_time.h"

#define PAD 4
#define DOT_R 3
#define TEXT_X 14  // past the unread dot or the task box
#define BOX 12     // task box side, drawn at x 1 (TEXT_X leaves 1 px each side)
#define BOX_Y 6
#define BOX_STROKE 2

static GRect text_box(const Layer *cell, GContext *ctx) {
  GRect b = layer_get_bounds(cell);
  GColor fg = menu_cell_layer_is_highlighted(cell) ? GColorWhite : GColorBlack;
  graphics_context_set_text_color(ctx, fg);
  graphics_context_set_fill_color(ctx, fg);
  return GRect(TEXT_X, 0, b.size.w - TEXT_X - PAD, b.size.h);
}

void row_draw_text(GContext *ctx, const Layer *cell, const char *text) {
  GRect box = text_box(cell, ctx);
  graphics_draw_text(ctx, text ? text : "", fonts_get_system_font(FONT_KEY_GOTHIC_18), box,
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

// The web UI's StateBox: empty, the top-left half filled (its 135 degree
// gradient), or filled with a check. On a highlighted row the box is white
// and the check takes the highlight background so it stays visible.
static void draw_task_box(GContext *ctx, bool highlighted, TaskBoxState state, uint8_t priority) {
  GColor ink = (GColor){.argb = task_box_color(priority, highlighted)};
  GColor bg = highlighted ? GColorCobaltBlue : GColorWhite;
  const int x = (TEXT_X - BOX) / 2;
  const int in = BOX - 2 * BOX_STROKE;
  const int ix = x + BOX_STROKE;
  const int iy = BOX_Y + BOX_STROKE;

  graphics_context_set_fill_color(ctx, ink);
  graphics_fill_rect(ctx, GRect(x, BOX_Y, BOX, BOX), 3, GCornersAll);
  graphics_context_set_fill_color(ctx, state == TB_DONE ? ink : bg);
  graphics_fill_rect(ctx, GRect(ix, iy, in, in), 1, GCornersAll);

  if (state == TB_IN_PROGRESS) {
    graphics_context_set_stroke_color(ctx, ink);
    graphics_context_set_stroke_width(ctx, 1);
    for (int r = 0; r < in; r++) {
      graphics_draw_line(ctx, GPoint(ix, iy + r), GPoint(ix + in - 1 - r, iy + r));
    }
  } else if (state == TB_DONE) {
    graphics_context_set_stroke_color(ctx, highlighted ? bg : GColorWhite);
    graphics_context_set_stroke_width(ctx, 2);
    graphics_draw_line(ctx, GPoint(x + 3, BOX_Y + 6), GPoint(x + 5, BOX_Y + 8));
    graphics_draw_line(ctx, GPoint(x + 5, BOX_Y + 8), GPoint(x + 9, BOX_Y + 4));
    graphics_context_set_stroke_width(ctx, 1);
  }
}

bool row_is_heading(const Row *row) {
  return ((row->flags >> RF_KIND_SHIFT) & 0xff) == ROW_KIND_HEADING;
}

static void draw_heading(GContext *ctx, const Layer *cell, const Row *row) {
  GRect b = layer_get_bounds(cell);
  graphics_context_set_fill_color(ctx, GColorLightGray);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, row->title, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(PAD, -2, b.size.w - 2 * PAD, b.size.h + 2),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

void row_draw(GContext *ctx, const Layer *cell, const Row *row) {
  if (row_is_heading(row)) {
    draw_heading(ctx, cell, row);
    return;
  }
  GRect text = text_box(cell, ctx);
  bool unread = row->flags & RF_UNREAD;
  TaskBoxState box = task_box_state(row->flags);
  if (box != TB_NONE) {
    draw_task_box(ctx, menu_cell_layer_is_highlighted(cell), box, task_box_priority(row->flags));
  } else if (unread) {
    graphics_fill_circle(ctx, GPoint(TEXT_X / 2, 12), DOT_R);
  }
  GRect title = GRect(text.origin.x, -2, text.size.w, 22);
  graphics_draw_text(ctx, row->title,
                     fonts_get_system_font(unread ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_18),
                     title, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  char age[16];
  char sub[200];
  watch_reltime(row->ts, age, sizeof(age));
  if (row->sub[0] && age[0]) {
    snprintf(sub, sizeof(sub), "%s \xC2\xB7 %s", row->sub, age);
  } else {
    snprintf(sub, sizeof(sub), "%s", row->sub[0] ? row->sub : age);
  }
  GRect sub_box = GRect(text.origin.x, 20, text.size.w, 20);
  graphics_draw_text(ctx, sub, fonts_get_system_font(FONT_KEY_GOTHIC_14), sub_box,
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}
