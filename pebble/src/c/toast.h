// The toast: a two-line bar over the bottom of whichever window is on top.
// It is not a window. Each window that can be on top calls toast_attach from
// its appear handler (the bar is then a child of that window's root layer,
// last, so it draws over everything) and toast_detach from its unload, so the
// bar follows pushes and pops. There is exactly one toast and one pending
// undo app-wide.
//
// An undoable toast offers "double-click Up to undo" for 10 s (the server's
// undo.expires_in) with a bar that empties over that time; others last 2 s.
#pragma once

#include <pebble.h>

// Called with the attach context after an undo's answer arrived (any answer:
// the server may have changed things either way) so the top window reloads
// what it shows.
typedef void (*ToastRefresh)(void *context);

// Puts the bar on window's root layer. refresh may be NULL.
void toast_attach(Window *window, ToastRefresh refresh, void *context);
// Takes the bar off window if it is on it. Call from the window's unload.
void toast_detach(Window *window);
// Frees the bar's layer; call at exit, before windows are destroyed.
void toast_deinit(void);

// Shows text (copied, cut to 255 bytes), replacing any toast and pending undo.
void toast_show(const char *text, bool undoable);

// True while the 10 s undo window is open.
bool toast_undo_pending(void);

// "Undo: <toast text>", plus "?" when question; cut on a UTF-8 boundary to fit n.
void toast_undo_title(char *out, size_t n, bool question);

// Asks the phone to undo now (no confirmation): the action menus' Undo item
// and the confirmation's check.
void toast_undo_now(void);

// Double-click Up: pending -> confirm_dialog "Undo: <text>?" -> toast_undo_now;
// nothing pending -> a double vibe.
void toast_double_click_up(void);

// How many undos (sent or answered) and other server-side changes
// (toast_note_change) there have been; a window compares it with the value it
// saw to learn that what it shows (beneath another window) is stale.
uint32_t toast_undo_count(void);

// Something changed what the windows show (a mark all read landed): each
// window reloads when it next appears, as after an undo.
void toast_note_change(void);
