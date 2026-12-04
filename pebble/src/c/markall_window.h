// Mark all read's confirmation, which is also its preview: "Mark N read?",
// the server's summary, the entries it would mark (the first 20), "and N
// more", and what stays unread, with a check beside Select on an action bar.
// Select marks exactly what it lists; Back cancels; Up/Down scroll.
//
// It keeps its rows in its own small store, not the rowstore, so the list
// underneath keeps its rows (and its indexes into PKJS's copy of them).
#pragma once

#include <pebble.h>

// Asks for the preview of a screen's scope and opens the confirmation
// ("Loading…" until it arrives). list_kind 0 is Home; index >= 0 is row
// index of list_kind (an event or task detail, or the Resources list's
// selected resource), index < 0 the list itself as filtered. Nothing to mark
// closes it again with the toast "Nothing unread here". One at a time.
void markall_window_push(uint8_t list_kind, int32_t index);

// The same confirmation for undoing the newest mark: asks the phone what the
// undo would change (REQ_UNDO_PREVIEW), titles it with the server's question
// and lists the entries; the check undoes (toast_undo_now) and closes, Back
// cancels. The watch's undo offer is held while it is open (toast_undo_hold).
// Every undo goes through here: the phone refuses one without a preview.
void markall_window_push_undo(void);
