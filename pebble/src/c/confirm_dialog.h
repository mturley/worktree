// A small "question + check on Select, Back cancels" window. Select pops the
// dialog, then calls on_yes. One dialog at a time (a second request while one
// is open is ignored).
#pragma once

#include <pebble.h>

// question is copied (cut to 255 bytes).
void confirm_dialog_show(const char *question, void (*on_yes)(void));
