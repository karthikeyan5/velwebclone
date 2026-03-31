// Package server provides HTTP handlers for the VelWebClone app.
// It registers API routes for the website cloner, quality gate,
// and agent-assisted fix workflows.
package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Job represents an async VelWebClone job.
type Job struct {
	ID        string                 `json:"id"`
	Type      string                 `json:"type"`
	Status    string                 `json:"status"`
	Error     string                 `json:"error,omitempty"`
	Result    map[string]interface{} `json:"result,omitempty"`
	CreatedAt time.Time              `json:"createdAt"`
	UpdatedAt time.Time              `json:"updatedAt"`
}

// jobStore holds all active and completed jobs in memory.
var jobStore = struct {
	sync.RWMutex
	jobs map[string]*Job
}{jobs: make(map[string]*Job)}

func getJob(id string) *Job {
	jobStore.RLock()
	defer jobStore.RUnlock()
	return jobStore.jobs[id]
}

func putJob(j *Job) {
	jobStore.Lock()
	defer jobStore.Unlock()
	jobStore.jobs[j.ID] = j
}

func updateJob(id, status string, result map[string]interface{}, jobErr string) {
	jobStore.Lock()
	defer jobStore.Unlock()
	if j, ok := jobStore.jobs[id]; ok {
		j.Status = status
		j.UpdatedAt = time.Now()
		if result != nil {
			j.Result = result
		}
		if jobErr != "" {
			j.Error = jobErr
		}
	}
}

// handleClone starts an async clone job.
func handleClone(w http.ResponseWriter, r *http.Request, appDir string) {
	if r.Method != "POST" {
		writeErr(w, 405, "method not allowed")
		return
	}

	var req struct {
		URL       string `json:"url"`
		Mode      string `json:"mode"`
		OutputDir string `json:"outputDir"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, 400, "invalid request body")
		return
	}
	if req.URL == "" {
		writeErr(w, 400, "url is required")
		return
	}
	if req.Mode == "" {
		req.Mode = "direct"
	}
	if req.OutputDir == "" {
		writeErr(w, 400, "outputDir is required")
		return
	}
	outputDir, err := safeOutputDir(req.OutputDir)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	req.OutputDir = outputDir

	job := &Job{
		ID:        generateJobID(),
		Type:      "clone",
		Status:    "pending",
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	putJob(job)

	go runCloneJob(job.ID, appDir, req.URL, req.Mode, req.OutputDir)

	writeJSON(w, 202, map[string]interface{}{
		"jobId":  job.ID,
		"status": job.Status,
	})
}

// handleQualityGate starts an async quality gate job.
func handleQualityGate(w http.ResponseWriter, r *http.Request, appDir string) {
	if r.Method != "POST" {
		writeErr(w, 405, "method not allowed")
		return
	}

	var req struct {
		OriginalURL string `json:"originalUrl"`
		CloneURL    string `json:"cloneUrl"`
		OutputDir   string `json:"outputDir"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, 400, "invalid request body")
		return
	}
	if req.OriginalURL == "" || req.CloneURL == "" || req.OutputDir == "" {
		writeErr(w, 400, "originalUrl, cloneUrl, and outputDir are required")
		return
	}
	qgOutputDir, err := safeOutputDir(req.OutputDir)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	req.OutputDir = qgOutputDir

	job := &Job{
		ID:        generateJobID(),
		Type:      "quality-gate",
		Status:    "pending",
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	putJob(job)

	go runQualityGateJob(job.ID, appDir, req.OriginalURL, req.CloneURL, req.OutputDir)

	writeJSON(w, 202, map[string]interface{}{
		"jobId":  job.ID,
		"status": job.Status,
	})
}

// handleFix starts an async agent fix job.
func handleFix(w http.ResponseWriter, r *http.Request, appDir string) {
	if r.Method != "POST" {
		writeErr(w, 405, "method not allowed")
		return
	}

	var req struct {
		Page    string   `json:"page"`
		Issues  []string `json:"issues"`
		WorkDir string   `json:"workDir"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, 400, "invalid request body")
		return
	}
	if req.WorkDir == "" {
		writeErr(w, 400, "workDir is required")
		return
	}
	workDir, err := safeWorkDir(req.WorkDir)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	req.WorkDir = workDir

	job := &Job{
		ID:        generateJobID(),
		Type:      "fix",
		Status:    "pending",
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	putJob(job)

	go runFixJob(job.ID, appDir, req.Page, req.Issues, req.WorkDir)

	writeJSON(w, 202, map[string]interface{}{
		"jobId":  job.ID,
		"status": job.Status,
	})
}

// handleStatus returns the current status of a job.
func handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		writeErr(w, 405, "method not allowed")
		return
	}

	jobID := strings.TrimPrefix(r.URL.Path, "/api/velwebclone/status/")
	jobID = strings.TrimSuffix(jobID, "/")
	if jobID == "" {
		writeErr(w, 400, "jobId is required")
		return
	}

	job := getJob(jobID)
	if job == nil {
		writeErr(w, 404, "job not found")
		return
	}

	writeJSON(w, 200, job)
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func generateJobID() string {
	b := make([]byte, 12)
	rand.Read(b)
	return "vwc-" + hex.EncodeToString(b)
}

// safeOutputDir validates and resolves an output directory path.
// It must be absolute and within /tmp/ or the Vel apps directory.
func safeOutputDir(dir string) (string, error) {
	cleaned := filepath.Clean(dir)
	if !filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("outputDir must be absolute, got %q", dir)
	}
	// Allow /tmp/ and common Vel work directories
	allowedPrefixes := []string{"/tmp/", "/home/"}
	for _, prefix := range allowedPrefixes {
		if strings.HasPrefix(cleaned, prefix) {
			return cleaned, nil
		}
	}
	return "", fmt.Errorf("outputDir %q not in allowed path (/tmp/ or /home/)", dir)
}

// safeWorkDir validates a work directory path.
func safeWorkDir(dir string) (string, error) {
	cleaned := filepath.Clean(dir)
	if !filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("workDir must be absolute, got %q", dir)
	}
	// Block sensitive system paths
	blockedPrefixes := []string{"/etc/", "/usr/", "/bin/", "/sbin/", "/var/", "/root/", "/proc/", "/sys/"}
	for _, prefix := range blockedPrefixes {
		if strings.HasPrefix(cleaned, prefix) {
			return "", fmt.Errorf("workDir %q is in a restricted path", dir)
		}
	}
	return cleaned, nil
}
