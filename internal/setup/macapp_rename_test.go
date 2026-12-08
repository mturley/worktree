package setup

import (
	"strings"
	"testing"
)

func TestMacAppPromptsSayMacApp(t *testing.T) {
	for _, s := range []string{macAppKeepPrompt, macAppInstallPrompt} {
		if strings.Contains(s, "menu bar") {
			t.Errorf("prompt still says %q: %s", "menu bar", s)
		}
		if !strings.Contains(s, "mac app") {
			t.Errorf("prompt does not say %q: %s", "mac app", s)
		}
	}
}
