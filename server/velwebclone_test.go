package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	vel "vel/pkg/vel"
)

func TestRegister(t *testing.T) {
	// Verify routes are registered without panic
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))
}

func TestHandleClone_MethodNotAllowed(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	req := httptest.NewRequest(http.MethodGet, "/api/velwebclone/clone", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", w.Code)
	}
}

func TestHandleClone_MissingURL(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	body := `{"outputDir":"/tmp/test"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/clone", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestHandleClone_MissingOutputDir(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	body := `{"url":"https://example.com"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/clone", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestHandleClone_AcceptsJob(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	body := `{"url":"https://example.com","outputDir":"/tmp/velwebclone-test-clone"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/clone", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d", w.Code)
	}

	var resp map[string]interface{}
	json.NewDecoder(w.Body).Decode(&resp)
	if resp["jobId"] == nil || resp["jobId"] == "" {
		t.Fatal("expected jobId in response")
	}
	if resp["status"] != "pending" {
		t.Fatalf("expected status pending, got %v", resp["status"])
	}
}

func TestHandleQualityGate_MissingFields(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	body := `{"originalUrl":"https://example.com"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/quality-gate", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestHandleQualityGate_AcceptsJob(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	body := `{"originalUrl":"https://example.com","cloneUrl":"file:///tmp/clone","outputDir":"/tmp/velwebclone-test-qg"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/quality-gate", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d", w.Code)
	}

	var resp map[string]interface{}
	json.NewDecoder(w.Body).Decode(&resp)
	if resp["jobId"] == nil {
		t.Fatal("expected jobId in response")
	}
}

func TestHandleFix_MissingWorkDir(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	body := `{"page":"index.html"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/fix", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestHandleStatus_NotFound(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	req := httptest.NewRequest(http.MethodGet, "/api/velwebclone/status/nonexistent-id", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w.Code)
	}
}

func TestHandleStatus_ReturnsJob(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	// Create a job via clone endpoint
	body := `{"url":"https://example.com","outputDir":"/tmp/velwebclone-test-status"}`
	req := httptest.NewRequest(http.MethodPost, "/api/velwebclone/clone", strings.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	var createResp map[string]interface{}
	json.NewDecoder(w.Body).Decode(&createResp)
	jobID := createResp["jobId"].(string)

	// Query status
	req = httptest.NewRequest(http.MethodGet, "/api/velwebclone/status/"+jobID, nil)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	var statusResp Job
	json.NewDecoder(w.Body).Decode(&statusResp)
	if statusResp.ID != jobID {
		t.Fatalf("expected job ID %s, got %s", jobID, statusResp.ID)
	}
	if statusResp.Type != "clone" {
		t.Fatalf("expected type clone, got %s", statusResp.Type)
	}
}

func TestHandleStatus_MissingJobID(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, velAppConfig(t))

	req := httptest.NewRequest(http.MethodGet, "/api/velwebclone/status/", nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestJobStore(t *testing.T) {
	job := &Job{
		ID:     "test-job-1",
		Type:   "clone",
		Status: "pending",
	}
	putJob(job)

	got := getJob("test-job-1")
	if got == nil {
		t.Fatal("expected job, got nil")
	}
	if got.Status != "pending" {
		t.Fatalf("expected pending, got %s", got.Status)
	}

	updateJob("test-job-1", "completed", map[string]interface{}{"score": 0.1}, "")
	got = getJob("test-job-1")
	if got.Status != "completed" {
		t.Fatalf("expected completed, got %s", got.Status)
	}
	if got.Result["score"] != 0.1 {
		t.Fatalf("expected score 0.1, got %v", got.Result["score"])
	}
}

func TestGenerateJobID(t *testing.T) {
	id1 := generateJobID()
	id2 := generateJobID()
	if id1 == id2 {
		t.Fatal("expected unique job IDs")
	}
	if !strings.HasPrefix(id1, "vwc-") {
		t.Fatalf("expected vwc- prefix, got %s", id1)
	}
}

func TestParseRMSEScore(t *testing.T) {
	dir := t.TempDir()
	report := `# Quality Gate Report

| Status | Page | RMSE | Diff Image |
|--------|------|------|------------|
| pass | /index | 0.150 | diff.png |
| fail | /about | 0.450 | diff.png |
`
	os.WriteFile(filepath.Join(dir, "report.md"), []byte(report), 0644)

	score := parseRMSEScore(dir)
	if score < 0.44 || score > 0.46 {
		t.Fatalf("expected ~0.45, got %f", score)
	}
}

func TestParseRMSEScore_NoReport(t *testing.T) {
	score := parseRMSEScore("/nonexistent/path")
	if score != 0 {
		t.Fatalf("expected 0 for missing report, got %f", score)
	}
}

func TestDiscoverEditableFiles(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html></html>"), 0644)
	os.WriteFile(filepath.Join(dir, "styles.css"), []byte("body{}"), 0644)
	os.WriteFile(filepath.Join(dir, "app.js"), []byte("//js"), 0644)
	os.WriteFile(filepath.Join(dir, "image.png"), []byte{}, 0644)

	// Add subdirectory files to test recursive discovery
	os.MkdirAll(filepath.Join(dir, "css"), 0755)
	os.WriteFile(filepath.Join(dir, "css", "main.css"), []byte("h1{}"), 0644)
	os.MkdirAll(filepath.Join(dir, "pages"), 0755)
	os.WriteFile(filepath.Join(dir, "pages", "about.html"), []byte("<html></html>"), 0644)

	files := discoverEditableFiles(dir)

	// Should find: index.html, styles.css, app.js, css/main.css, pages/about.html (not image.png)
	if len(files) != 5 {
		t.Fatalf("expected 5 files, got %d: %+v", len(files), files)
	}

	editableCount := 0
	for _, f := range files {
		if f.Editable {
			editableCount++
		}
	}
	// html(3) and css(2) are editable, js(1) is not
	if editableCount != 4 {
		t.Fatalf("expected 4 editable files, got %d", editableCount)
	}
}

func TestSafeOutputDir(t *testing.T) {
	tests := []struct {
		dir     string
		wantErr bool
	}{
		{"/tmp/velwebclone-test", false},
		{"/home/claw/work", false},
		{"/etc/passwd", true},
		{"../../../etc", true},
		{"relative/path", true},
	}
	for _, tt := range tests {
		_, err := safeOutputDir(tt.dir)
		if (err != nil) != tt.wantErr {
			t.Errorf("safeOutputDir(%q) err=%v, wantErr=%v", tt.dir, err, tt.wantErr)
		}
	}
}

func TestSafeWorkDir(t *testing.T) {
	tests := []struct {
		dir     string
		wantErr bool
	}{
		{"/home/claw/vel/apps/clone", false},
		{"/tmp/work", false},
		{"/etc/shadow", true},
		{"/usr/bin/something", true},
		{"relative", true},
	}
	for _, tt := range tests {
		_, err := safeWorkDir(tt.dir)
		if (err != nil) != tt.wantErr {
			t.Errorf("safeWorkDir(%q) err=%v, wantErr=%v", tt.dir, err, tt.wantErr)
		}
	}
}

func TestHasAnySuffix(t *testing.T) {
	tests := []struct {
		s        string
		suffixes []string
		want     bool
	}{
		{"index.html", []string{".html", ".htm"}, true},
		{"page.htm", []string{".html", ".htm"}, true},
		{"style.css", []string{".html", ".htm"}, false},
		{"style.css", []string{".css"}, true},
		{"", []string{".css"}, false},
	}
	for _, tt := range tests {
		got := hasAnySuffix(tt.s, tt.suffixes...)
		if got != tt.want {
			t.Errorf("hasAnySuffix(%q, %v) = %v, want %v", tt.s, tt.suffixes, got, tt.want)
		}
	}
}

func velAppConfig(t *testing.T) vel.AppConfig {
	t.Helper()
	return vel.AppConfig{
		Name:      "velwebclone",
		Dir:       t.TempDir(),
		Workspace: t.TempDir(),
	}
}
