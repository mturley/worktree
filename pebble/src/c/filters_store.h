// The list filters, persisted across launches (persist_*). On first launch
// (or an unreadable blob) they are filters_default(): unread only.
#pragma once

#include "filters.h"

Filters filters_store_get(void);

// Keeps f and saves it.
void filters_store_set(Filters f);
