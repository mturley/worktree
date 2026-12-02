// Package browseropen opens a URL in a browser on this machine.
package browseropen

import (
	"errors"
	"os/exec"
	"runtime"
)

// Command returns the command+args to open url. With inCmux it uses
// `cmux open` so the URL lands in a cmux browser pane; otherwise the
// platform opener (`open` on macOS, `xdg-open` on Linux). Nil when there is
// no opener for goos.
func Command(url string, inCmux bool, goos string) []string {
	if inCmux {
		return []string{"cmux", "open", url}
	}
	switch goos {
	case "darwin":
		return []string{"open", url}
	case "linux":
		return []string{"xdg-open", url}
	default:
		return nil
	}
}

// Default opens url in the system default browser (never cmux's) and does
// not wait for the opener to exit.
func Default(url string) error {
	argv := Command(url, false, runtime.GOOS)
	if argv == nil {
		return errors.New("no browser opener on " + runtime.GOOS)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }() // reap the child
	return nil
}
