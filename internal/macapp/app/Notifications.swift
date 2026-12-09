import Foundation
import UserNotifications
import WebKit

/// Notifications for the pages the app hosts, through
/// `UNUserNotificationCenter`.
///
/// A `WKWebView` has no `Notification` API at all, so a page the app hosts
/// cannot show one itself. It asks instead, over the `worktreeAsk` reply
/// channel (`ui/src/lib/macBridge.ts`), and this is what answers.
///
/// **The whole contract is that an answer of true means delivered.** The
/// server offers each notification to one tab at a time and waits for an ack
/// (`internal/webui/tabs.go`), moving on to the next candidate — another tab,
/// or cmux — when the ack says it was not shown. So a false answer costs
/// nothing: the notification still reaches Mike somewhere. A false *true*
/// loses it outright, because the server stops looking. Nothing here replies
/// true until the system has accepted the request.
///
/// Clicks route back into the **page**, not the app:
/// `openNotificationTarget` (`ui/src/lib/browserNotify.ts`) does careful
/// per-param merging — a resource notification must not close an open task
/// modal, a task notification must not drop the selected resource — and none
/// of that is reimplemented here. The app carries the notification's id in
/// the request's `userInfo` and hands it back to the page that asked, which
/// looks the message up in its own map and opens the target itself.
@MainActor
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    /// What the page asked the app to show. The fields are
    /// `NotificationMsg`'s (`ui/src/api/types.ts`), which the page sends
    /// verbatim.
    struct Message {
        let id: String
        let title: String
        let subtitle: String
        let body: String
        /// The page's browser-`Notification` tag. Empty for a notification
        /// that collapses with nothing.
        let tag: String

        /// `body` as it arrives from `postMessage`. Only `title` is required:
        /// a notification with no visible title is not worth showing, while
        /// every other field is legitimately empty for some notification the
        /// server sends.
        init?(_ body: [String: Any]) {
            guard let id = body["id"] as? String, !id.isEmpty,
                  let title = body["title"] as? String, !title.isEmpty else { return nil }
            self.id = id
            self.title = title
            self.subtitle = body["subtitle"] as? String ?? ""
            self.body = body["body"] as? String ?? ""
            self.tag = body["tag"] as? String ?? ""
        }
    }

    /// The user clicked a notification the app showed: its id as the page
    /// knows it, and the web view that asked for it — nil when that view has
    /// gone, or when the app has no record of the id at all (it was shown by
    /// an earlier run of the app, or has aged out of the map below).
    var onClick: ((String, WKWebView?) -> Void)?

    /// Where the id travels, and the key the click reads it back out of.
    /// nonisolated so the click delegate, which does not run on the main
    /// actor, can read it.
    private nonisolated static let idKey = "notification_id"

    /// How long, and how many, shown notifications stay routable. Matches the
    /// page's own map (`NOTIFICATION_CLICK_TTL_MS` and
    /// `NOTIFICATION_CLICK_MAX` in `ui/src/lib/browserNotify.ts`): the page is
    /// the authority on what a click opens, so remembering a notification for
    /// longer than it does would buy nothing.
    private static let clickTTL: TimeInterval = 60 * 60
    private static let clickMax = 100

    /// One shown notification's route home. A class so the web view can be
    /// weak: a window that has closed must not be held alive by a banner
    /// still sitting in Notification Center.
    private final class Route {
        let id: String
        let at: Date
        weak var view: WKWebView?

        init(id: String, view: WKWebView?) {
            self.id = id
            self.at = Date()
            self.view = view
        }
    }

    /// Oldest first, so pruning is from the front.
    private var routes: [Route] = []

    /// Whether this run has already asked for authorization. A burst of
    /// notifications must not queue a request each.
    private var asked = false

    private let center = UNUserNotificationCenter.current()

    /// Takes over the notification centre's delegate, which is what makes
    /// clicks and foreground banners reach this object. Called from
    /// `applicationDidFinishLaunching`, because a click that *launched* the
    /// app is delivered as soon as launching finishes and would otherwise
    /// find no delegate.
    func start() {
        center.delegate = self
    }

    /// This app's authorization, in the page's `NotificationPermission`
    /// spelling: the `notifyPermission` ask. `provisional` and `ephemeral`
    /// count as granted — a notification sent under either is delivered,
    /// which is all the page is asking about.
    func permission() async -> String {
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            return "granted"
        case .denied:
            return "denied"
        default:
            // .notDetermined, and anything a later macOS adds: undecided is
            // the safe reading, since it is the one that offers to ask.
            return "default"
        }
    }

    /// Asks the system for authorization, prompting if it is still undecided,
    /// and answers whether notifications are now allowed: the
    /// `notifyRequest` ask, which the page sends only from an explicit click
    /// on its Allow button. It waits for the prompt, because somebody is
    /// looking at it.
    func request() async -> Bool {
        asked = true
        do {
            return try await center.requestAuthorization(options: [.alert, .sound])
        } catch {
            return false
        }
    }

    /// Shows `msg`, answering whether it was actually delivered: the `notify`
    /// ask.
    ///
    /// **Authorization is requested lazily, on the first attempt** rather than
    /// at launch, so the app never prompts for a feature Mike may not use in a
    /// given session. But an undecided first attempt answers **false** and
    /// does not wait for the prompt. Two reasons, and either alone would
    /// settle it: the server gives a tab 5s to ack (`tabRegistry.ackTimeout`)
    /// and a permission prompt will outlast that, so waiting would miss the
    /// ack anyway; and once the server had moved on and shown the
    /// notification elsewhere, showing it here too would duplicate it. False
    /// is also simply the truthful answer — nothing was delivered. The prompt
    /// still goes up, so the next notification can be.
    func show(_ msg: Message, from view: WKWebView?) async -> Bool {
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            break
        case .notDetermined:
            if !asked {
                asked = true
                Task { [weak self] in _ = await self?.request() }
            }
            return false
        default:
            return false
        }

        let content = UNMutableNotificationContent()
        content.title = msg.title
        // Native fields rather than the browser path's "subtitle\nbody" in
        // one blob: the system has somewhere to put each.
        content.subtitle = msg.subtitle
        content.body = msg.body
        content.sound = .default
        content.userInfo = [Notifications.idKey: msg.id]
        if !msg.tag.isEmpty {
            content.threadIdentifier = msg.tag
        }
        // The page's tag means what it means to a browser `Notification`: a
        // later notification with the same tag REPLACES the earlier one
        // rather than stacking beside it. UNUserNotificationCenter replaces
        // by request identifier, so the tag IS the identifier. An untagged
        // notification collapses with nothing, so it takes its own id, which
        // the server generates per offer and is therefore unique.
        let identifier = msg.tag.isEmpty ? msg.id : msg.tag
        do {
            try await center.add(UNNotificationRequest(identifier: identifier,
                                                       content: content, trigger: nil))
        } catch {
            // Most likely UNErrorDomain 1 for a bundle Launch Services does
            // not know about (a `make macapp` build in bin/), which fails
            // instantly and with no prompt. Either way it was not delivered.
            return false
        }
        remember(msg.id, view)
        return true
    }

    /// `window.__worktreeNotificationClicked?.(id)` — the hook `useSSE`
    /// installs on every page the app hosts. It returns nothing, so there is
    /// no answer to act on: a page that has reloaded since, or whose own map
    /// has dropped the id, is a documented no-op.
    static func clickScript(for id: String) -> String {
        "window.__worktreeNotificationClicked?.(\(JS.string(id)))"
    }

    private func remember(_ id: String, _ view: WKWebView?) {
        prune()
        routes.removeAll { $0.id == id }
        routes.append(Route(id: id, view: view))
        if routes.count > Notifications.clickMax {
            routes.removeFirst(routes.count - Notifications.clickMax)
        }
    }

    private func prune() {
        let cutoff = Date().addingTimeInterval(-Notifications.clickTTL)
        routes.removeAll { $0.at < cutoff }
    }

    /// The web view that asked for `id`, if it is still around.
    private func view(for id: String) -> WKWebView? {
        prune()
        return routes.last { $0.id == id }?.view
    }

    private func clicked(_ id: String) {
        onClick?(id, view(for: id))
    }

    // MARK: - UNUserNotificationCenterDelegate

    /// Without this, a notification that arrives while the app is the active
    /// one is delivered silently to Notification Center and shows no banner —
    /// and `show` would then have claimed a notification Mike never saw. The
    /// app is frequently active, since its own windows are what he is working
    /// in.
    ///
    /// `nonisolated` with an explicit hop, rather than letting the class's
    /// `@MainActor` cover it: the notification centre does not promise which
    /// queue it calls a delegate on, and these are optional protocol methods,
    /// so a conformance the compiler declines to match would silently never
    /// fire.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        // The id is read out here so nothing but a String crosses into the
        // main actor.
        let id = response.notification.request.content.userInfo[Notifications.idKey] as? String
        // Handling a click is putting a window in front and telling a page:
        // there is no background work the completion handler should wait for.
        completionHandler()
        guard let id else { return }
        Task { @MainActor [weak self] in self?.clicked(id) }
    }
}
