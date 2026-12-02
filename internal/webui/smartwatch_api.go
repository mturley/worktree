package webui

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/mturley/worktree/internal/uisession"
)

// The smartwatch API (/api/smartwatch/*) serves a watch app whose requests
// come from the phone's Pebble app: PebbleKit JS in a hidden Android WebView
// loaded from file://. Such a page has an opaque origin, so it can neither
// keep the session cookie (third-party, SameSite=Lax) nor pass
// guardMutations (Origin: null). These routes therefore authenticate with
// a bearer token instead, and ONLY with it:
//
//   - requireSession reads `Authorization: Bearer <token>` on these paths
//     and ignores the cookie; every other /api/ path reads only the cookie.
//   - guardMutations skips its origin checks on these paths. Forgery needs a
//     credential the browser attaches by itself, and a bearer header is never
//     one: a cross-site page cannot set it without a CORS preflight, which
//     this server never answers. POST /api/smartwatch/login answers its token
//     in the body, which a cross-site page cannot read either.
//
// The token is a uisession token of scope "smartwatch": requireSession
// refuses it on every other path, and refuses a browser session here. A watch
// shows up (and is revoked) in Settings → Devices like any browser.
const (
	smartwatchPrefix     = "/api/smartwatch/"
	smartwatchLoginPath  = "/api/smartwatch/login"
	smartwatchAPIVersion = 1
	maxDeviceLabelLen    = 40
)

func isSmartwatchPath(p string) bool { return strings.HasPrefix(p, smartwatchPrefix) }

// bearerToken returns the token of an `Authorization: Bearer <token>` header.
func bearerToken(r *http.Request) (string, bool) {
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return "", false
	}
	token = strings.TrimSpace(token)
	return token, token != ""
}

type smartwatchLoginResponse struct {
	APIVersion int    `json:"api_version"`
	Token      string `json:"token"`
	Handle     string `json:"handle"`
	Label      string `json:"label"`
}

// handleSmartwatchLogin is POST /api/login for a watch: the same password
// check, but the session token comes back in the body, never as a cookie.
func (s *Server) handleSmartwatchLogin(w http.ResponseWriter, r *http.Request) {
	if s.Security == nil {
		writeError(w, http.StatusServiceUnavailable, "authentication is not configured")
		return
	}
	var req struct {
		Password string `json:"password"`
		// Device names the session in Settings → Devices, e.g. "Pebble Time 2".
		Device string `json:"device"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !passwordMatches(req.Password, s.Security.password()) {
		time.Sleep(loginFailDelay)
		writeError(w, http.StatusUnauthorized, "incorrect password")
		return
	}
	if _, err := s.Security.Sessions.DeleteExpired(); err != nil && s.Logger != nil {
		s.Logger.Printf("deleting expired sessions: %v", err)
	}
	label := smartwatchLabel(req.Device)
	token, sess, err := s.Security.Sessions.CreateScoped(label, uisession.ScopeSmartwatch)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not create a session")
		return
	}
	writeJSON(w, http.StatusOK, smartwatchLoginResponse{
		APIVersion: smartwatchAPIVersion,
		Token:      token,
		Handle:     sess.Handle,
		Label:      sess.Label,
	})
}

// smartwatchLabel is the Devices tab's name for a watch session. The device
// name comes from the client, so it is cut to printable text and a length.
func smartwatchLabel(device string) string {
	device = strings.Map(func(r rune) rune {
		if unicode.IsPrint(r) {
			return r
		}
		return -1
	}, strings.TrimSpace(device))
	if r := []rune(device); len(r) > maxDeviceLabelLen {
		device = string(r[:maxDeviceLabelLen])
	}
	if device == "" {
		return "Smartwatch"
	}
	return "Smartwatch — " + device
}

type smartwatchPingResponse struct {
	APIVersion int           `json:"api_version"`
	ServerTime string        `json:"server_time"`
	Label      string        `json:"label"`
	Unread     UnreadSummary `json:"unread"`
}

// handleSmartwatchPing proves the whole path works (name resolution, TLS,
// Host allowlist, bearer token) and answers the app-wide unread state, the
// same numbers as `worktree unread`.
func (s *Server) handleSmartwatchPing(w http.ResponseWriter, r *http.Request) {
	sess, _ := currentSession(r)
	unread, err := s.AppUnread()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read unread state")
		return
	}
	writeJSON(w, http.StatusOK, smartwatchPingResponse{
		APIVersion: smartwatchAPIVersion,
		ServerTime: time.Now().UTC().Format(time.RFC3339),
		Label:      sess.Label,
		Unread:     unread,
	})
}
