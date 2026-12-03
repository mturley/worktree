// The centered one-line state text ("Loading…", "Nothing unread", an error)
// that a window shows over (or beside) its content, never a blank screen.
#pragma once

#include <pebble.h>

#define STATUS_LOADING "Loading\xE2\x80\xA6"  // "Loading…"
#define STATUS_UNREACHABLE "Can't reach worktree. Same Wi-Fi?"
#define STATUS_LOGGED_OUT "Logged out: open Settings in the Pebble app"
#define STATUS_NOT_CONFIGURED "Open worktree's Settings in the Pebble app"
#define STATUS_FAILED "Something went wrong"

typedef struct StatusLayer StatusLayer;

// NULL when out of memory. Hidden until a text is set.
StatusLayer *status_layer_create(GRect frame);
void status_layer_destroy(StatusLayer *s);
Layer *status_layer_get_layer(StatusLayer *s);

// Shows text (copied; cut to 255 bytes on a UTF-8 boundary), or hides the
// layer for NULL or "".
void status_layer_set_text(StatusLayer *s, const char *text);

// Moves the layer; a frame under 120 px high uses a smaller font.
void status_layer_set_frame(StatusLayer *s, GRect frame);

// The copy for an ERR_CODE; ERR_HTTP shows the server's text when there is one.
const char *status_error_text(int32_t code, const char *server_text);
