// The app glance in the launcher: "12 unread · 2 tasks" as of the last fresh
// home. It is the only thing that stays on the watch while the app is closed.
#pragma once

#include "home_cache.h"

void glance_update(const HomeCounts *c);
// Removes the glance's text (after a log out: the counts are not this login's).
void glance_clear(void);
