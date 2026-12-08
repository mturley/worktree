# Task 2 report: rename bundle, migrate old one, pin signing identifier

## Implemented
- `macapp.AppName = "Worktree.app"`; `macapp.OldAppNames = {"Worktree Menu Bar.app"}`; `Paths.OldApps`. `BundleID` and `ExecName` unchanged.
- `Info.plist.tmpl`: `CFBundleName`/`CFBundleDisplayName` = `Worktree`.
- `build.go`: after swiftc and the plist write, before `swapIn`, runs `codesign --force -s - -i <BundleID> <staging>`; failure returns an error mentioning codesign, old bundle untouched, staging removed.
- `main.swift`: comment about ad-hoc signing so `SourceHash` moves and installed apps rebuild.
- `setup/macapp.go`: `macAppState.OldInstalled`; `detectMacApp` sets it from `Paths.OldApps`; `decideMacApp` treats it as installed (Rebuild when new bundle missing or hash differs, else Keep). New helper `removeOldMacApps(d)` (warns on failure, never aborts) used by:
  - Rebuild path: only after the build and the LaunchAgent rewrite.
  - Keep path (added in round 2, coordinator ruling): unconditional sweep, no build.
- Uninstall, uninstall preview and `MacAppUninstallPreview` cover new and old bundle names.
- Existing `fakeSwiftc` now accepts `codesign`; `TestBuildRunsSwiftcAndWritesPlist` expects swiftc then codesign.

## Tests added
Round 1: TestBuildSignsBundleWithBundleID, TestBuildFailsWhenCodesignFails, TestDefaultPathsListsOldApps, TestDecideMacAppTreatsOldBundleAsInstalled, TestDecideMacAppPrefersNewBundleWhenBothPresent, TestRunMacAppRebuildMigratesOldBundle (ordering: old exists during swiftc, gone after, login item points at new; failed build keeps old), TestUninstallRemovesOldAndNewBundles, plus a decide table row.
Round 2: TestRunMacAppKeepRemovesOldBundle, TestEmbeddedPlistNames (CFBundleName, CFBundleDisplayName, CFBundleIdentifier, CFBundleExecutable on the real embedded template).

## TDD Evidence
Honest account:
- Round 1 tests were written AFTER the implementation. They were not RED-then-GREEN. I verified afterwards only by `git stash`-ing macapp.go, build.go and setup/macapp.go: the test packages then failed to compile (`p.OldApps undefined`, `s.OldInstalled undefined`), which shows they depend on the new code but not that each asserts behaviour the old code lacked.
- Round 2, genuine RED then GREEN:
  - Keep sweep: `go test ./internal/setup -run KeepRemovesOld` -> `FAIL: old bundle still exists after Keep` (Keep path returned nil without sweeping). After adding `removeOldMacApps` to the Keep path: PASS.
  - Plist names: the template was already correct, so the new test passed immediately. To make it a real check I temporarily mutated the template names back to "Worktree Menu Bar": `FAIL CFBundleName = "Worktree Menu Bar", want "Worktree"` (and DisplayName). Reverted with `git checkout`, test passes. Identifier/executable assertions were not mutation-checked.
- Final: `go test ./internal/macapp ./internal/setup ./cmd` all ok, including TestUninstallCoversEverySetupStep. (TestSwapInIgnoresFailedCleanup prints its expected pre-existing warning.)

## Concerns
- Rebuild previously returned an error if removing the old bundle failed; now it warns and continues (per the ruling).
- Nothing was built or installed for real; no OS interaction. Not verified against a real codesign.
