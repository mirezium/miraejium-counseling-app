// AINOTE 연결 도우미.
//
// 상담일지앱(https://mirezium.github.io)이 같은 컴퓨터의 AINOTE PC 앱
// 로컬 API와 로컬 AI(Ollama)를 쓸 수 있도록 중간에서 전달만 하는 작은
// 프로그램이다. 두 프로그램 모두 CORS 허용 헤더를 주지 않아 브라우저가
// 응답을 막으므로, 이 도우미가 허용된 origin에만 CORS 헤더를 붙여
// 응답을 돌려준다.
//
// 보안 원칙:
//   - 127.0.0.1에서만 듣는다(외부 네트워크에서 접근 불가).
//   - 상담일지앱 origin에서 온 요청만 허용한다.
//   - 전용 헤더(X-Ainote-Helper: 1)가 있어야 전달한다.
//   - AINOTE는 읽기 전용 경로(GET health/fileList/list/file/content)만,
//     Ollama는 요약 생성(POST /ollama/api/generate)과 모델 확인
//     (GET /ollama/api/tags)만 전달한다. 그 외 경로는 거부한다.
//   - 노트 제목·내용·토큰·요약 원문을 로그에 남기지 않는다.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	defaultHelperPort    = 46589
	defaultAinotePort    = 46588
	defaultOllamaPort    = 11434
	defaultAllowOrigin   = "https://mirezium.github.io"
	maxResponseBytes     = 20 << 20 // 20MiB
	maxOllamaRequestByte = 4 << 20  // 요약 요청 본문 상한 4MiB
	maxOllamaResponseByt = 4 << 20  // 요약 응답 상한 4MiB
	upstreamTimeout      = 10 * time.Second
	ollamaTimeout        = 300 * time.Second // 모델 첫 실행·긴 전사 요약 대비
)

var allowedPaths = map[string]bool{
	"/open-model-note/health":       true,
	"/open-model-note/fileList":     true,
	"/open-model-note/list":         true,
	"/open-model-note/file/content": true,
}

type helper struct {
	ainotePort  int
	ollamaPort  int
	allowOrigin string
	client      *http.Client
	// upstreamBase를 비워 두면 http://127.0.0.1:<ainotePort>를 쓴다(테스트용).
	upstreamBase string
	// ollamaBase를 비워 두면 http://127.0.0.1:<ollamaPort>를 쓴다(테스트용).
	ollamaBase string
}

func (h *helper) setCORS(w http.ResponseWriter, origin string) {
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	w.Header().Set("Vary", "Origin")
}

func writeJSONError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"code": status,
		"msg":  message,
		"data": nil,
	})
}

func (h *helper) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin != h.allowOrigin {
		// 허용되지 않은 웹사이트에는 CORS 헤더도 주지 않는다.
		writeJSONError(w, http.StatusForbidden, "허용되지 않은 주소에서 온 요청입니다.")
		return
	}
	h.setCORS(w, origin)

	if r.Method == http.MethodOptions {
		reqMethod := r.Header.Get("Access-Control-Request-Method")
		if reqMethod != "" && reqMethod != http.MethodGet && reqMethod != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "허용되지 않은 요청 방식입니다.")
			return
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set(
			"Access-Control-Allow-Headers",
			"Accept, Authorization, Content-Type, X-Ainote-Helper, X-Ainote-Upstream-Port, X-Ollama-Upstream-Port",
		)
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if r.Header.Get("X-Ainote-Helper") != "1" {
		writeJSONError(w, http.StatusForbidden, "상담일지앱 전용 헤더가 없습니다.")
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ollama/") {
		h.serveOllama(w, r)
		return
	}
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "읽기(GET) 요청만 허용합니다.")
		return
	}
	if !allowedPaths[r.URL.Path] {
		writeJSONError(w, http.StatusForbidden, "허용되지 않은 경로입니다. 노트 읽기만 가능합니다.")
		return
	}

	upstreamPort := h.ainotePort
	if raw := strings.TrimSpace(r.Header.Get("X-Ainote-Upstream-Port")); raw != "" {
		port, err := strconv.Atoi(raw)
		if err != nil || port < 1 || port > 65535 {
			writeJSONError(w, http.StatusBadRequest, "AINOTE 포트 값이 올바르지 않습니다.")
			return
		}
		upstreamPort = port
	}

	base := h.upstreamBase
	if base == "" {
		base = fmt.Sprintf("http://127.0.0.1:%d", upstreamPort)
	}
	target := base + r.URL.Path
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}

	ctx, cancel := context.WithTimeout(r.Context(), upstreamTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "AINOTE PC 앱 요청을 만들지 못했습니다.")
		return
	}
	if accept := r.Header.Get("Accept"); accept != "" {
		req.Header.Set("Accept", accept)
	}
	if auth := r.Header.Get("Authorization"); auth != "" {
		req.Header.Set("Authorization", auth)
	}

	resp, err := h.client.Do(req)
	if err != nil {
		// 오류 종류만 알리고 주소·내용은 남기지 않는다.
		fmt.Fprintln(os.Stderr, "AINOTE PC 앱에 연결하지 못했습니다. PC 앱 실행·로그인·동기화를 확인해 주세요.")
		writeJSONError(w, http.StatusBadGateway, "AINOTE PC 앱에 연결하지 못했습니다.")
		return
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "AINOTE PC 앱 응답을 읽지 못했습니다.")
		return
	}
	if len(body) > maxResponseBytes {
		writeJSONError(w, http.StatusBadGateway, "AINOTE PC 앱 응답이 너무 큽니다.")
		return
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	} else {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(body)
}

// serveOllama는 로컬 AI(Ollama) 요약 요청만 전달한다.
// 허용: POST /ollama/api/generate, GET /ollama/api/tags. 그 외는 거부한다.
// 요청·응답 본문(상담 원문·요약)은 로그에 남기지 않는다.
func (h *helper) serveOllama(w http.ResponseWriter, r *http.Request) {
	var upstreamPath string
	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/ollama/api/generate":
		upstreamPath = "/api/generate"
	case r.Method == http.MethodGet && r.URL.Path == "/ollama/api/tags":
		upstreamPath = "/api/tags"
	default:
		writeJSONError(w, http.StatusForbidden, "허용되지 않은 경로입니다. 로컬 AI 요약만 가능합니다.")
		return
	}

	ollamaPort := h.ollamaPort
	if ollamaPort == 0 {
		ollamaPort = defaultOllamaPort
	}
	if raw := strings.TrimSpace(r.Header.Get("X-Ollama-Upstream-Port")); raw != "" {
		port, err := strconv.Atoi(raw)
		if err != nil || !validPort(port) {
			writeJSONError(w, http.StatusBadRequest, "Ollama 포트 값이 올바르지 않습니다.")
			return
		}
		ollamaPort = port
	}

	var body io.Reader
	if r.Method == http.MethodPost {
		data, err := io.ReadAll(io.LimitReader(r.Body, maxOllamaRequestByte+1))
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "요약 요청을 읽지 못했습니다.")
			return
		}
		if len(data) > maxOllamaRequestByte {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "요약 요청이 너무 큽니다. 원문을 나눠 시도해 주세요.")
			return
		}
		body = strings.NewReader(string(data))
	}

	base := h.ollamaBase
	if base == "" {
		base = fmt.Sprintf("http://127.0.0.1:%d", ollamaPort)
	}
	ctx, cancel := context.WithTimeout(r.Context(), ollamaTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, r.Method, base+upstreamPath, body)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "로컬 AI(Ollama) 요청을 만들지 못했습니다.")
		return
	}
	if ct := r.Header.Get("Content-Type"); ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	if accept := r.Header.Get("Accept"); accept != "" {
		req.Header.Set("Accept", accept)
	}

	resp, err := h.client.Do(req)
	if err != nil {
		fmt.Fprintln(os.Stderr, "로컬 AI(Ollama)에 연결하지 못했습니다. Ollama 실행 여부를 확인해 주세요.")
		writeJSONError(w, http.StatusBadGateway, "로컬 AI(Ollama)에 연결하지 못했습니다.")
		return
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, maxOllamaResponseByt+1))
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, "로컬 AI(Ollama) 응답을 읽지 못했습니다.")
		return
	}
	if len(respBody) > maxOllamaResponseByt {
		writeJSONError(w, http.StatusBadGateway, "로컬 AI(Ollama) 응답이 너무 큽니다.")
		return
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	} else {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(respBody)
}

func validPort(port int) bool { return port >= 1 && port <= 65535 }

func main() {
	helperPort := flag.Int("port", defaultHelperPort, "도우미가 들을 포트")
	ainotePort := flag.Int("ainote-port", defaultAinotePort, "AINOTE PC 앱 로컬 API 포트")
	ollamaPort := flag.Int("ollama-port", defaultOllamaPort, "로컬 AI(Ollama) 포트")
	allowOrigin := flag.String("allow-origin", defaultAllowOrigin, "허용할 상담일지앱 주소(origin)")
	flag.Parse()

	if !validPort(*helperPort) || !validPort(*ainotePort) || !validPort(*ollamaPort) {
		fmt.Fprintln(os.Stderr, "포트 값이 올바르지 않습니다. 1~65535 사이의 숫자를 입력해 주세요.")
		os.Exit(2)
	}
	origin := strings.TrimSpace(*allowOrigin)
	if origin == "" || strings.Contains(origin, " ") {
		fmt.Fprintln(os.Stderr, "허용 주소 값이 올바르지 않습니다.")
		os.Exit(2)
	}

	addr := fmt.Sprintf("127.0.0.1:%d", *helperPort)
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		if errors.Is(err, os.ErrExist) || strings.Contains(err.Error(), "address already in use") ||
			strings.Contains(err.Error(), "Only one usage of each socket address") {
			fmt.Fprintf(os.Stderr, "연결 도우미가 이미 실행 중입니다(포트 %d). 이 창은 닫아도 됩니다.\n", *helperPort)
		} else {
			fmt.Fprintln(os.Stderr, "연결 도우미를 시작하지 못했습니다. 포트 사용 여부를 확인해 주세요.")
		}
		os.Exit(1)
	}

	h := &helper{
		ainotePort:  *ainotePort,
		ollamaPort:  *ollamaPort,
		allowOrigin: origin,
		// 시간 제한은 요청별 context로 건다(AINOTE 10초, Ollama 요약 300초).
		client: &http.Client{},
	}
	server := &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
	}

	fmt.Println("AINOTE 연결 도우미가 실행 중입니다.")
	fmt.Printf("상담일지앱(%s)의 노트 읽기 요청은 AINOTE PC 앱(포트 %d)으로, 로컬 AI 요약 요청은 Ollama(포트 %d)로 전달합니다.\n", origin, *ainotePort, *ollamaPort)
	fmt.Println("노트 내용과 상담 원문은 기록하지 않습니다. 종료하려면 이 창에서 Ctrl+C를 누르거나 창을 닫으세요.")

	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, "연결 도우미가 오류로 종료됐습니다.")
		os.Exit(1)
	}
}
