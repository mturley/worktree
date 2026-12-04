// The toast: a two-line bar over the bottom of whichever window is on top
// (its content width: the icon strip stays clear).
// It is not a window. Each window that can be on top calls toast_attach from
// its appear handler (the bar is then a child of that window's root layer,
// last, so it draws over everything) and toast_detach from its unload, so the
// bar follows pushes and pops. There is exactly one toast and one pending
// undo app-wide.
//
// An undoable toast offers "Hold ● for Undo" (hold Select: its menu has the
// Undo item) for 10 s (the server's undo.expires_in) with a bar that empties
// over that time; others last 2 s. Undo always goes through its confirmation.
#pragma once

#include <pebble.h>

// Called with the attach context after an undo's answer arrived (any answer,
// an error or the request timing out: the server may have changed things
// either way) so the top window reloads what it shows.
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

// Like toast_show for a phone answer: undoable when TOAST_UNDO is set, and the
// answer's UNDO_ACTION is kept for the menus' label.
void toast_show_answer(DictionaryIterator *iter, const char *text);

// While held, the pending undo does not run out on the watch (its bar stops
// emptying): the undo's confirmation holds it while open. Releasing while
// still pending starts a full 10 s offer again. A hold with nothing pending
// does nothing.
void toast_undo_hold(bool held);

// Drops the pending undo (not the toast): the phone said it has none.
void toast_undo_forget(void);

// "Undo: <action>" (the server's UNDO_ACTION, else the toast text); cut on a
// UTF-8 boundary to fit n.
void toast_undo_title(char *out, size_t n);

// Asks the phone to undo now (a held offer resumes with what was left, so the
// confirmation's release does not restart a full one while this is in flight). Only the undo confirmation's check calls it
// (markall_window_push_undo): the phone refuses an undo no preview came before.
void toast_undo_now(void);

// True while the undo's request is out (sent or pending). A window that
// appears then must not reload for toast_undo_count's change: its request
// would displace the undo's, whose answer then never arrives. The answer
// (or its failure) refreshes the window on top instead.
bool toast_undo_waiting(void);

// Forgets the pending undo and any toast (the login they belong to is gone).
void toast_clear(void);

// How many undos (counted once each, when sent) and other server-side changes
// (toast_note_change) there have been; a window compares it with the value it
// saw to learn that what it shows (beneath another window) is stale.
uint32_t toast_undo_count(void);

// Something changed what the windows show (a mark all read landed): each
// window reloads when it next appears, as after an undo.
void toast_note_change(void);
