package browseropen

import (
	"slices"
	"testing"
)

func TestBrowserOpenCommand(t *testing.T) {
	t.Parallel()
	cases := []struct {
		inCmux bool
		goos   string
		want   []string
	}{
		{true, "darwin", []string{"cmux", "open", "u"}},
		{false, "darwin", []string{"open", "u"}},
		{false, "linux", []string{"xdg-open", "u"}},
		{false, "windows", nil},
	}
	for _, c := range cases {
		if got := Command("u", c.inCmux, c.goos); !slices.Equal(got, c.want) {
			t.Errorf("Command(u, %v, %s) = %v, want %v", c.inCmux, c.goos, got, c.want)
		}
	}
}
