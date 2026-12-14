import { Route, Router, Switch } from "wouter"
import { useEffect, useState } from "react"
import { Alert, Button, Center, Stack, Text } from "@mantine/core"
import { useSSE } from "./hooks/useSSE"
import { useSession } from "./hooks/useSession"
import { useMacNavigateHook } from "./hooks/useMacNavigateHook"
import { useTabPresence } from "./hooks/useTabPresence"
import { useUnreadFavicon } from "./hooks/useUnreadFavicon"
import { useTooltipLayer } from "./hooks/useTooltipLayer"
import { useRecentsRouter } from "./hooks/useRecentsRouter"
import { useMacFollowBridge } from "./hooks/useMacFollowBridge"
import { CmuxFollower } from "./components/CmuxFollower"
import { MacSteerPrompt } from "./components/MacSteerPrompt"
import { HomeWorktreeBanner } from "./components/HomeWorktreeBanner"
import { RecentsStrip } from "./components/recents/RecentsStrip"
import { JobToasts } from "./components/jobs/JobToasts"
import { JobModalHost } from "./components/jobs/JobModalHost"
import { UpdateBanner } from "./components/UpdateBanner"
import { MiniApp } from "./MiniApp"
import { isMiniRoute } from "./lib/miniMode"
import { postToMac } from "./lib/macBridge"
import { useHomeLocation } from "./lib/useHomeLocation"
import { HomePage } from "./pages/HomePage"
import { LoginPage } from "./pages/LoginPage"
import { WorktreeDetailPage } from "./pages/WorktreeDetailPage"
import { SettingsProvider } from "./components/settings/SettingsContext"
import { TaskModalProvider } from "./components/tasks/modal/TaskModalProvider"
import { TaskDetailModal } from "./components/tasks/modal/TaskDetailModal"

export function App() {
  const session = useSession()
  if (session.state === "loading") return null
  if (session.state === "unauthenticated") return <LoginPage />
  if (session.state === "error") {
    return <ServerUnreachable error={session.error} onRetry={session.retry} />
  }
  return <AuthenticatedApp />
}

const RELOAD_AFTER_SECONDS = 6

// A full reload rather than a retry: the usual cause is the server restarting
// after a reinstall, and reloading picks up the new build's assets too.
function ServerUnreachable({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const [secondsLeft, setSecondsLeft] = useState(RELOAD_AFTER_SECONDS)
  useEffect(() => {
    const id = window.setInterval(() => setSecondsLeft((s) => s - 1), 1000)
    return () => window.clearInterval(id)
  }, [])
  // Lets the macOS app show its disconnected icon; the countdown below does
  // the reload.
  useEffect(() => postToMac({ type: "unreachable" }), [])
  useEffect(() => {
    if (secondsLeft <= 0) window.location.reload()
  }, [secondsLeft])
  return (
    <Center mih="100vh" p="md">
      <Stack gap="sm" maw={420}>
        <Alert color="red" title="Couldn't reach the worktree server">
          {error instanceof Error ? error.message : "The request failed."}
        </Alert>
        <Text size="sm" c="dimmed">
          Reloading the page in {Math.max(secondsLeft, 0)}s…
        </Text>
        <Button variant="default" onClick={onRetry}>Retry</Button>
      </Stack>
    </Center>
  )
}

// Mounted only with a session, so the event stream never opens while logged
// out. The login screen leaves the URL untouched, so a deep link from a cmux
// pane lands on its page once logged in.
function AuthenticatedApp() {
  return isMiniRoute() ? <MiniApp /> : <FullApp />
}

// A component only because a hook can be called from inside the Router
// alone, and FullApp renders the Router.
function MacNavigateHook() {
  const { pending, go, stay } = useMacNavigateHook()
  return <MacSteerPrompt pending={pending} onGo={go} onStay={stay} />
}

// Same reason as MacNavigateHook: it reads the Router's location.
function RecentsRouterHook() {
  useRecentsRouter()
  return null
}

function FullApp() {
  useSSE()
  // Tells the server where this tab is, so a browser notification comes out
  // of the tab that best matches it (see internal/webui/tabs.go).
  useTabPresence()
  // Beside useSSE rather than in a page: the tab says the same thing wherever
  // you are in the app, and the stream is what keeps both of them current.
  useUnreadFavicon()
  // Tooltips in scrolling content open under the pinned headers and cards
  // while those are stuck over it.
  useTooltipLayer()
  // Keeps the macOS window's toolbar toggle in step with this window's
  // "Follow cmux" state; a no-op in a browser.
  useMacFollowBridge()
  return (
    // The custom hook keeps this tab's home worktree in the URL across every
    // navigation — the only carrier that survives a cmux pane restore.
    <Router hook={useHomeLocation}>
      {/* Above everything else on every page, like the nav banner below. */}
      <UpdateBanner />
      {/*
        Outside the Switch, not inside a page: it belongs on every route but
        one, and putting it in each page would mean remembering to add it to
        the next page someone writes. Inside the Router because it reads the
        current location to decide.
      */}
      <HomeWorktreeBanner />
      {/*
        Below the banner and above every page's own content, which the strip
        sticks over: it is primary navigation, so it stays in view. It hides
        itself with fewer than two worktree entries, and the worktree detail
        page reads its height and that decision from lib/recentsStrip.
      */}
      <RecentsStrip />
      {/* Every page, for the same reason; it navigates, so it needs the Router. */}
      <CmuxFollower />
      {/* Full UI only: the mac app steers a window through it (not MiniApp). */}
      <MacNavigateHook />
      {/* Records each worktree the location lands on for the recents strip. */}
      <RecentsRouterHook />
      {/* One Settings modal for every page: the home page's cog and the
          worktree page's "Re-enable it in Settings" links both open it. */}
      <SettingsProvider>
        {/* One task modal for every page, driven by ?task=<id>: any page
            opens it with useTaskModal().open(id). */}
        <TaskModalProvider>
          <Switch>
            <Route path="/" component={HomePage} />
            {/* Keyed by worktree, so switching worktrees mounts a fresh page:
                its modals (add resource, delete, submit review…) close rather
                than carry over and act on the next worktree. A query-only
                change keeps the page. */}
            <Route path="/worktree/:path*">
              {(params) => <WorktreeDetailPage key={params["path*"]} />}
            </Route>
            <Route>Not found</Route>
          </Switch>
          <TaskDetailModal />
          {/* Every ongoing background job in every tab, and the modal a
              toast opens; both navigate, so they sit inside the Router. */}
          <JobToasts />
          <JobModalHost />
        </TaskModalProvider>
      </SettingsProvider>
    </Router>
  )
}
