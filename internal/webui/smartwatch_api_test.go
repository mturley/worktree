package webui

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/mturley/worktree/internal/uisession"
)

// watchRequest is a request as the Pebble app's PebbleKit JS sends it: from
// a file:// page, so an opaque Origin and a cross-site Sec-Fetch-Site.
func watchRequest(method, path, body, token string) *http.Request {
	req := apiRequest(method, path, body)
	req.Header.Set("Origin", "null")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req
}

func smartwatchLogin(t *testing.T, h http.Handler, device string) smartwatchLoginResponse {
	t.Helper()
	rec := serve(h, watchRequest("POST", smartwatchLoginPath,
		`{"password":"`+testPassword+`","device":"`+device+`"}`, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("smartwatch login: status %d %s", rec.Code, rec.Body)
	}
	var out smartwatchLoginResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSmartwatchLoginAnswersATokenAndNoCookie(t *testing.T) {
	srv, _, _ := securedServer(t)
	h := srv.Handler()
	rec := serve(h, watchRequest("POST", smartwatchLoginPath,
		`{"password":"`+testPassword+`","device":"Pebble Time 2"}`, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d %s; want 200 from an opaque-origin page", rec.Code, rec.Body)
	}
	if c := rec.Result().Cookies(); len(c) != 0 {
		t.Fatalf("cookies %v; the smartwatch login must not set one", c)
	}
	var out smartwatchLoginResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Token == "" || out.Handle == "" || out.APIVersion != smartwatchAPIVersion {
		t.Fatalf("response %+v; want a token, handle and api_version", out)
	}
	if out.Label != "Smartwatch — Pebble Time 2" {
		t.Fatalf("label %q", out.Label)
	}
}

func TestSmartwatchLoginWithWrongPassword(t *testing.T) {
	srv, _, _ := securedServer(t)
	rec := serve(srv.Handler(), watchRequest("POST", smartwatchLoginPath, `{"password":"nope"}`, ""))
	if rec.Code != http.StatusUnauthorized || strings.Contains(rec.Body.String(), "token") {
		t.Fatalf("status %d %s; want 401 and no token", rec.Code, rec.Body)
	}
}

func TestSmartwatchLoginStillNeedsJSON(t *testing.T) {
	srv, _, _ := securedServer(t)
	req := watchRequest("POST", smartwatchLoginPath, `{"password":"`+testPassword+`"}`, "")
	req.Header.Set("Content-Type", "text/plain")
	if rec := serve(srv.Handler(), req); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("status %d, want 415", rec.Code)
	}
}

func TestSmartwatchLoginStillChecksHost(t *testing.T) {
	srv, _, _ := securedServer(t)
	req := watchRequest("POST", smartwatchLoginPath, `{"password":"`+testPassword+`"}`, "")
	req.Host = "rebound.evil.example"
	if rec := serve(srv.Handler(), req); rec.Code != http.StatusBadRequest {
		t.Fatalf("status %d, want 400 from the Host guard", rec.Code)
	}
}

func TestSmartwatchPingWithToken(t *testing.T) {
	srv, _, _ := securedServer(t)
	h := srv.Handler()
	login := smartwatchLogin(t, h, "")
	rec := serve(h, watchRequest("GET", "/api/smartwatch/ping", "", login.Token))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d %s", rec.Code, rec.Body)
	}
	var out smartwatchPingResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Label != "Smartwatch" || out.ServerTime == "" || out.APIVersion != smartwatchAPIVersion {
		t.Fatalf("response %+v", out)
	}
}

func TestSmartwatchTokenIsNotACookieAndViceVersa(t *testing.T) {
	srv, _, _ := securedServer(t)
	h := srv.Handler()
	watch := smartwatchLogin(t, h, "")
	browser := login(t, h)

	// The watch's token as a bearer header outside /api/smartwatch/.
	req := apiRequest("GET", "/api/session", "")
	req.Header.Set("Authorization", "Bearer "+watch.Token)
	if rec := serve(h, req); rec.Code != http.StatusUnauthorized {
		t.Errorf("bearer on /api/session: status %d, want 401", rec.Code)
	}
	// The browser's cookie on the smartwatch API.
	if rec := serve(h, apiRequest("GET", "/api/smartwatch/ping", "", browser)); rec.Code != http.StatusUnauthorized {
		t.Errorf("cookie on /api/smartwatch/ping: status %d, want 401", rec.Code)
	}
}

func TestRevokedSmartwatchTokenIsRefused(t *testing.T) {
	srv, store, _ := securedServer(t)
	h := srv.Handler()
	watch := smartwatchLogin(t, h, "Pebble")
	if _, err := store.Revoke(watch.Handle); err != nil {
		t.Fatal(err)
	}
	rec := serve(h, watchRequest("GET", "/api/smartwatch/ping", "", watch.Token))
	if rec.Code != http.StatusUnauthorized || rec.Header().Get(loginRequiredHeader) != "1" {
		t.Fatalf("status %d; want 401 with %s", rec.Code, loginRequiredHeader)
	}
}

func TestOpaqueOriginIsStillRefusedOutsideTheSmartwatchAPI(t *testing.T) {
	srv, _, _ := securedServer(t)
	req := watchRequest("POST", "/api/login", `{"password":"`+testPassword+`"}`, "")
	if rec := serve(srv.Handler(), req); rec.Code != http.StatusForbidden {
		t.Fatalf("status %d, want 403: only /api/smartwatch/ skips the origin checks", rec.Code)
	}
}

func TestBearerToken(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"Bearer abc":   "abc",
		"bearer  abc ": "abc",
		"Basic abc":    "",
		"Bearer ":      "",
		"":             "",
		"abc":          "",
	}
	for header, want := range cases {
		r, _ := http.NewRequest("GET", "/", nil)
		if header != "" {
			r.Header.Set("Authorization", header)
		}
		got, ok := bearerToken(r)
		if got != want || ok != (want != "") {
			t.Errorf("%q: got %q %v, want %q", header, got, ok, want)
		}
	}
}

func TestSmartwatchLabel(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"":                       "Smartwatch",
		"  ":                     "Smartwatch",
		"Pebble Time 2":          "Smartwatch — Pebble Time 2",
		"a\x00b\nc":              "Smartwatch — abc",
		strings.Repeat("x", 100): "Smartwatch — " + strings.Repeat("x", maxDeviceLabelLen),
	}
	for in, want := range cases {
		if got := smartwatchLabel(in); got != want {
			t.Errorf("smartwatchLabel(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSmartwatchTokenRefusedAsCookie(t *testing.T) {
	srv, _, _ := securedServer(t)
	h := srv.Handler()
	watch := smartwatchLogin(t, h, "Pebble")
	cookie := &http.Cookie{Name: sessionCookieName, Value: watch.Token}
	rec := serve(h, apiRequest("GET", "/api/session", "", cookie))
	if rec.Code != http.StatusUnauthorized || rec.Header().Get(loginRequiredHeader) != "1" {
		t.Fatalf("status %d; want 401 with %s", rec.Code, loginRequiredHeader)
	}
}

func TestBrowserSessionRefusedAsBearer(t *testing.T) {
	srv, store, _ := securedServer(t)
	h := srv.Handler()
	token, _, err := store.Create("browser")
	if err != nil {
		t.Fatal(err)
	}
	rec := serve(h, watchRequest("GET", "/api/smartwatch/ping", "", token))
	if rec.Code != http.StatusUnauthorized || rec.Header().Get(loginRequiredHeader) != "1" {
		t.Fatalf("status %d; want 401 with %s", rec.Code, loginRequiredHeader)
	}
}

func TestExpiredSmartwatchTokenIsRefused(t *testing.T) {
	srv, _, clock := securedServer(t)
	h := srv.Handler()
	watch := smartwatchLogin(t, h, "Pebble")
	clock.t = clock.t.Add(uisession.Lifetime + time.Minute)
	rec := serve(h, watchRequest("GET", "/api/smartwatch/ping", "", watch.Token))
	if rec.Code != http.StatusUnauthorized || rec.Header().Get(loginRequiredHeader) != "1" {
		t.Fatalf("status %d; want 401 with %s", rec.Code, loginRequiredHeader)
	}
}

func TestSmartwatchSessionListedWithScope(t *testing.T) {
	srv, _, _ := securedServer(t)
	h := srv.Handler()
	watch := smartwatchLogin(t, h, "Pebble")
	browser := login(t, h)
	rec := serve(h, apiRequest("GET", "/api/sessions", "", browser))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d %s", rec.Code, rec.Body)
	}
	var list []sessionDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, d := range list {
		switch {
		case d.Handle == watch.Handle:
			found = true
			if d.Scope != "smartwatch" {
				t.Errorf("watch scope %q", d.Scope)
			}
		case d.Scope != "":
			t.Errorf("browser session scope %q", d.Scope)
		}
	}
	if !found {
		t.Fatal("watch session not listed")
	}
	if !strings.Contains(rec.Body.String(), `"scope":"smartwatch"`) {
		t.Errorf("body lacks scope: %s", rec.Body)
	}
}
