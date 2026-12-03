// The rows of the list on screen, owned here. Pure C: no pebble.h.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define ROWSTORE_MAX 100

typedef struct {
  char *title;
  char *sub;
  int32_t ts;
  uint32_t flags;
} Row;

// Frees every row and sets the count to 0.
void rowstore_reset(void);

// Stores a copy of the strings at index, replacing (and freeing) any row
// there, and grows the count to index + 1. False when index >= ROWSTORE_MAX
// or memory ran out; the store is then unchanged.
bool rowstore_set(uint16_t index, const char *title, const char *sub, int32_t ts, uint32_t flags);

uint16_t rowstore_count(void);

// NULL for an index at or past the count, or one never set.
const Row *rowstore_get(uint16_t index);

// True once the store holds ROWSTORE_MAX rows.
bool rowstore_full(void);

// Replaces the flags of the row at index (an unread mark's new state). False
// when there is no such row.
bool rowstore_set_flags(uint16_t index, uint32_t flags);
