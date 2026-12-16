import { Group } from "@mantine/core"
import { CmuxSyncButton } from "./CmuxSyncButton"
import { RefreshWatchersButton } from "./RefreshWatchersButton"
import { SettingsButton } from "./SettingsButton"
import { WatcherLogsButton } from "./watcherlog/WatcherLogsButton"

/**
 * The page-wide controls at the top right of every header: refresh the
 * watchers, the watcher logs, cmux syncing, and Settings. The mini view
 * leaves Settings out (the mac app has its own) and opens the logs
 * full-screen, since its popover is too small for a modal.
 *
 * Syncing sits here because it is the one place that is on every page at
 * every width — the toggle it replaced was in two headers and dropped
 * altogether on a narrow worktree page. The mini view leaves it out too: the
 * mac window's own toolbar carries that switch a few pixels above.
 */
export function HeaderActions({
  settings = true,
  cmuxSync = true,
  fullScreenLogs,
}: {
  settings?: boolean
  cmuxSync?: boolean
  fullScreenLogs?: boolean
}) {
  return (
    <Group gap={4} wrap="nowrap" data-testid="header-actions" style={{ flex: "none" }}>
      <RefreshWatchersButton />
      <WatcherLogsButton fullScreen={fullScreenLogs} />
      {cmuxSync && <CmuxSyncButton />}
      {settings && <SettingsButton />}
    </Group>
  )
}
