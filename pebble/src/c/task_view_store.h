// The Tasks list's view options, persisted across launches (persist_*). On
// first launch (or an unreadable blob) they are task_view_default().
#pragma once

#include "task_view.h"

TaskView task_view_store_get(void);

// Keeps v and saves it.
void task_view_store_set(TaskView v);
