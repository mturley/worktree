// worktree watch app. Task 2 leaves only the shell: AppMessage is opened and
// an empty window is pushed. The screens come with the following tasks.

#include <pebble.h>

static Window *s_window;

static void window_load(Window *window) {}

static void window_unload(Window *window) {}

static void init(void) {
  app_message_open(2048, 512);
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){
                                           .load = window_load,
                                           .unload = window_unload,
                                       });
  window_stack_push(s_window, true);
}

static void deinit(void) {
  window_destroy(s_window);
}

int main(void) {
  init();
  app_event_loop();
  deinit();
  return 0;
}
