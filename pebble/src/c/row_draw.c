#include "row_draw.h"

#include "proto.h"
#include "watch_time.h"

#define PAD 4
#define DOT_R 3
#define TEXT_X 14  // past the unread dot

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

void row_draw(GContext *ctx, const Layer *cell, const Row *row) {
  GRect text = text_box(cell, ctx);
  bool unread = row->flags & RF_UNREAD;
  if (unread) {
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
