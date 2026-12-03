#include "status_layer.h"

#include "proto.h"

#define TEXT_MAX 256
#define MARGIN 8
#define SMALL_BELOW 120

struct StatusLayer {
  Layer *layer;
  char text[TEXT_MAX];
};

typedef struct {
  StatusLayer *owner;
} StatusData;

static void update(Layer *layer, GContext *ctx) {
  StatusLayer *s = ((StatusData *)layer_get_data(layer))->owner;
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  GFont font = fonts_get_system_font(b.size.h < SMALL_BELOW ? FONT_KEY_GOTHIC_18_BOLD
                                                            : FONT_KEY_GOTHIC_24_BOLD);
  GRect box = GRect(MARGIN, 0, b.size.w - 2 * MARGIN, b.size.h);
  GSize size = graphics_text_layout_get_content_size(s->text, font, box,
                                                     GTextOverflowModeWordWrap,
                                                     GTextAlignmentCenter);
  if (size.h < box.size.h) {
    box.origin.y = (box.size.h - size.h) / 2 - 4;  // the font's top padding
    box.size.h = size.h + 8;
  }
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, s->text, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter,
                     NULL);
}

StatusLayer *status_layer_create(GRect frame) {
  StatusLayer *s = malloc(sizeof(StatusLayer));
  if (!s) {
    return NULL;
  }
  s->text[0] = '\0';
  s->layer = layer_create_with_data(frame, sizeof(StatusData));
  if (!s->layer) {
    free(s);
    return NULL;
  }
  ((StatusData *)layer_get_data(s->layer))->owner = s;
  layer_set_update_proc(s->layer, update);
  layer_set_hidden(s->layer, true);
  return s;
}

void status_layer_destroy(StatusLayer *s) {
  if (!s) {
    return;
  }
  layer_destroy(s->layer);
  free(s);
}

Layer *status_layer_get_layer(StatusLayer *s) {
  return s->layer;
}

void status_layer_set_text(StatusLayer *s, const char *text) {
  if (!text || !text[0]) {
    s->text[0] = '\0';
    layer_set_hidden(s->layer, true);
    return;
  }
  size_t n = strlen(text);
  if (n >= TEXT_MAX) {
    n = TEXT_MAX - 1;
    // Back off to the start of a UTF-8 character.
    while (n > 0 && ((uint8_t)text[n] & 0xC0) == 0x80) {
      n--;
    }
  }
  memcpy(s->text, text, n);
  s->text[n] = '\0';
  layer_set_hidden(s->layer, false);
  layer_mark_dirty(s->layer);
}

void status_layer_set_frame(StatusLayer *s, GRect frame) {
  layer_set_frame(s->layer, frame);
  layer_mark_dirty(s->layer);
}

const char *status_error_text(int32_t code, const char *server_text) {
  switch (code) {
    case ERR_UNREACHABLE:
      return STATUS_UNREACHABLE;
    case ERR_LOGGED_OUT:
      return STATUS_LOGGED_OUT;
    case ERR_NOT_CONFIGURED:
      return STATUS_NOT_CONFIGURED;
    default:
      return server_text && server_text[0] ? server_text : STATUS_FAILED;
  }
}
