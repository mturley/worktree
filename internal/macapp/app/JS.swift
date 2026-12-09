import Foundation

/// Quoting for the scripts the app evaluates in a page.
///
/// Every value the app passes into a page — a steer's path, a clicked
/// notification's id — goes through here, so nothing inside a value can alter
/// the script around it. Shared rather than written twice: there is exactly
/// one correct way to do this and two copies would be one too many.
enum JS {
    /// `s` as a JavaScript string literal, quotes included. JSON escapes a
    /// slash as `\/`, which JavaScript reads back as a plain `/`, so a path
    /// arrives at the page unchanged.
    static func string(_ s: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: s,
                                                     options: [.fragmentsAllowed]),
              let json = String(data: data, encoding: .utf8) else { return "\"\"" }
        return json
    }
}
