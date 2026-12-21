package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testOrigin = "https://mirezium.github.io"

func fakeAinote(t *testing.T, seen *[]string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*seen = append(*seen, r.Method+" "+r.URL.RequestURI()+" auth="+r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = io.WriteString(w, `{"code":200,"msg":"Success","data":{"enabled":true,"status":"ok"}}`)
	}))
}

func newTestHelper(upstream string) *helper {
	return &helper{
		ainotePort:   46588,
		allowOrigin:  testOrigin,
		client:       &http.Client{},
		upstreamBase: upstream,
	}
}

func doRequest(h http.Handler, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestAllowedOriginAndHeaderProxiesReadOnly(t *testing.T) {
	var seen []string
	upstream := fakeAinote(t, &seen)
	defer upstream.Close()
	h := newTestHelper(upstream.URL)

	rec := doRequest(h, http.MethodGet, "/open-model-note/health", map[string]string{
		"Origin":          testOrigin,
		"X-Ainote-Helper": "1",
		"Authorization":   "Bearer 가상토큰",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != testOrigin {
		t.Fatalf("Allow-Origin = %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Private-Network"); got != "true" {
		t.Fatalf("Allow-Private-Network = %q", got)
	}
	if !strings.Contains(rec.Body.String(), `"enabled":true`) {
		t.Fatalf("body not forwarded: %s", rec.Body.String())
	}
	if len(seen) != 1 || !strings.Contains(seen[0], "GET /open-model-note/health") ||
		!strings.Contains(seen[0], "auth=Bearer 가상토큰") {
		t.Fatalf("upstream saw %v", seen)
	}
}

func TestPreflight(t *testing.T) {
	h := newTestHelper("http://127.0.0.1:1")
	rec := doRequest(h, http.MethodOptions, "/open-model-note/fileList", map[string]string{
		"Origin":                         testOrigin,
		"Access-Control-Request-Method":  "GET",
		"Access-Control-Request-Headers": "x-ainote-helper",
	})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Access-Control-Allow-Headers"), "X-Ainote-Helper") {
		t.Fatalf("Allow-Headers = %q", rec.Header().Get("Access-Control-Allow-Headers"))
	}
}

func TestRejectsOtherOrigin(t *testing.T) {
	var seen []string
	upstream := fakeAinote(t, &seen)
	defer upstream.Close()
	h := newTestHelper(upstream.URL)

	rec := doRequest(h, http.MethodGet, "/open-model-note/health", map[string]string{
		"Origin":          "https://example.com",
		"X-Ainote-Helper": "1",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d", rec.Code)
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("CORS header leaked to other origin")
	}
	if len(seen) != 0 {
		t.Fatalf("upstream must not be called, saw %v", seen)
	}
}

func TestRejectsMissingHelperHeader(t *testing.T) {
	var seen []string
	upstream := fakeAinote(t, &seen)
	defer upstream.Close()
	h := newTestHelper(upstream.URL)

	rec := doRequest(h, http.MethodGet, "/open-model-note/fileList", map[string]string{
		"Origin": testOrigin,
	})
	if rec.Code != http.StatusForbidden || len(seen) != 0 {
		t.Fatalf("status = %d, upstream calls = %d", rec.Code, len(seen))
	}
}

func TestRejectsWritePathsAndMethods(t *testing.T) {
	var seen []string
	upstream := fakeAinote(t, &seen)
	defer upstream.Close()
	h := newTestHelper(upstream.URL)
	headers := map[string]string{"Origin": testOrigin, "X-Ainote-Helper": "1"}

	for _, path := range []string{
		"/open-model-note/file/create",
		"/open-model-note/file/delete",
		"/open-model-note/file/rename",
		"/open-model/sync",
		"/",
	} {
		if rec := doRequest(h, http.MethodGet, path, headers); rec.Code != http.StatusForbidden {
			t.Fatalf("GET %s status = %d", path, rec.Code)
		}
	}
	if rec := doRequest(h, http.MethodPost, "/open-model-note/health", headers); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d", rec.Code)
	}
	if len(seen) != 0 {
		t.Fatalf("upstream must not be called, saw %v", seen)
	}
}

func TestUpstreamDownReturns502(t *testing.T) {
	h := newTestHelper("http://127.0.0.1:1")
	rec := doRequest(h, http.MethodGet, "/open-model-note/health", map[string]string{
		"Origin":          testOrigin,
		"X-Ainote-Helper": "1",
	})
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != testOrigin {
		t.Fatal("error response must still carry CORS header for allowed origin")
	}
}

func TestBadUpstreamPortHeaderRejected(t *testing.T) {
	h := newTestHelper("http://127.0.0.1:1")
	rec := doRequest(h, http.MethodGet, "/open-model-note/health", map[string]string{
		"Origin":                 testOrigin,
		"X-Ainote-Helper":        "1",
		"X-Ainote-Upstream-Port": "99999",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d", rec.Code)
	}
}
