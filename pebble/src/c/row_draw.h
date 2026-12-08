// Draws one list row in a MenuLayer cell: the unread dot, the title (bold
// while unread) and "sub · age". Shared by the lists and the mark all read
// confirmation, which lists the same rows.
#pragma once

#include <pebble.h>

#include "rowstore.h"

#define ROW_DRAW_H 44  // a row's cell height

#define ROW_HEADER_H 18  // a heading row's cell height

// True for a heading row (kind letter 'H'): a group's title, never selected.
bool row_is_heading(const Row *row);

// A heading row is drawn as a grey band with its title.
void row_draw(GContext *ctx, const Layer *cell, const Row *row);

// A one-line text in a row's place (a list's extra last row, a note).
void row_draw_text(GContext *ctx, const Layer *cell, const char *text);
