// The home counts as the watch caches them between launches, and the texts
// the home screen and the app glance make of them. Pure C: no pebble.h.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// persist_* keys used by the app. One place, so they never collide.
#define PERSIST_KEY_HOME 1
#define PERSIST_KEY_FILTERS 2

typedef struct {
  int32_t act_unread, tasks_open, tasks_unread, res_count, res_unread;
  int32_t fetched_at;  // Unix seconds (UTC) the counts came from the server; 0 = never
} HomeCounts;

// Version byte + six little-endian int32s.
#define HOME_CACHE_VERSION 1
#define HOME_CACHE_SIZE 25

// Writes the HOME_CACHE_SIZE-byte blob; writes nothing when n is smaller.
void home_cache_encode(const HomeCounts *c, uint8_t *buf, size_t n);

// False (and *out untouched) for a blob of the wrong length or version.
bool home_cache_decode(const uint8_t *buf, size_t n, HomeCounts *out);

// The home rows, top to bottom.
enum { HOME_ROW_ACTIVITY, HOME_ROW_TASKS, HOME_ROW_RESOURCES, HOME_ROW_COUNT };

// A row's subtitle: "12 unread", "4 open · 2 new", "9 · 3 unread"; "" for an
// unknown row. All these always NUL-terminate when n > 0, cutting if they must.
void home_cache_row_text(const HomeCounts *c, int row, char *out, size_t n);

// The app glance: "12 unread · 2 tasks" (tasks with something new).
void home_cache_glance_text(const HomeCounts *c, char *out, size_t n);

// "as of 5m" for counts fetched at c->fetched_at, seen at now (both UTC);
// utc_offset (seconds east of UTC) makes a date past a week the local one.
// "" when the counts were never fetched.
void home_cache_age_text(const HomeCounts *c, int32_t now, int32_t utc_offset, char *out,
                         size_t n);
