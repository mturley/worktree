#include "confirm_dialog.h"

#define PAD 8
#define QUESTION_MAX 256
#define CHECK_W 28

static Window *s_window;
static TextLayer *s_text;
static Layer *s_check;
static void (*s_on_yes)(void);
static char s_question[QUESTION_MAX];

// The check mark is drawn with lines: the watch fonts may lack a check glyph.
static void check_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  int16_t cx = b.size.w / 2;
  int16_t cy = b.size.h / 2;
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 4);
  graphics_draw_line(ctx, GPoint(cx - 10, cy), GPoint(cx - 3, cy + 8));
  graphics_draw_line(ctx, GPoint(cx - 3, cy + 8), GPoint(cx + 10, cy - 8));
}

static void select_click(ClickRecognizerRef rec, void *context) {
  void (*yes)(void) = s_on_yes;
  // Pop first: the window underneath is on top again when the action runs.
  window_stack_remove(s_window, true);
  if (yes) {
    yes();
  }
}

static void click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);
  s_text = text_layer_create(GRect(PAD, PAD, b.size.w - 2 * PAD - CHECK_W, b.size.h - 2 * PAD));
  if (s_text) {
    text_layer_set_font(s_text, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD));
    text_layer_set_overflow_mode(s_text, GTextOverflowModeWordWrap);
    text_layer_set_text(s_text, s_question);
    layer_add_child(root, text_layer_get_layer(s_text));
  }
  s_check = layer_create(GRect(b.size.w - CHECK_W - 2, b.size.h / 2 - 20, CHECK_W, 40));
  if (s_check) {
    layer_set_update_proc(s_check, check_update);
    layer_add_child(root, s_check);
  }
  window_set_click_config_provider(window, click_config);
}

static void window_unload(Window *window) {
  if (s_text) {
    text_layer_destroy(s_text);
    s_text = NULL;
  }
  if (s_check) {
    layer_destroy(s_check);
    s_check = NULL;
  }
  window_destroy(window);
  s_window = NULL;
}

void confirm_dialog_show(const char *question, void (*on_yes)(void)) {
  if (s_window) {
    return;
  }
  snprintf(s_question, sizeof(s_question), "%s", question ? question : "");
  s_on_yes = on_yes;
  s_window = window_create();
  if (!s_window) {
    return;
  }
  window_set_window_handlers(s_window, (WindowHandlers){.load = window_load,
                                                        .unload = window_unload});
  window_stack_push(s_window, true);
}
