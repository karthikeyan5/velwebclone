package server

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"vel/pkg/agent"
)

const (
	qualityThreshold = 0.3
	maxRetries       = 3
	// scriptTimeout is generous because freeze.sh can take several minutes
	// for large sites. Override with VELWEBCLONE_SCRIPT_TIMEOUT env var.
	scriptTimeoutSeconds = 600
)

// runCloneJob orchestrates the full clone workflow:
// freeze → quality gate → (optional agent fix) → done.
//
// Modes:
//   - "direct"  — freeze only, no LLM involvement (default)
//   - "refined" — freeze + agent-assisted body rewrite
func runCloneJob(jobID, appDir, url, mode, outputDir string) {
	updateJob(jobID, "running", nil, "")

	// Step 1: Freeze — discover pages and capture frozen HTML + screenshots
	freezeDir := filepath.Join(outputDir, "frozen")
	if err := os.MkdirAll(freezeDir, 0755); err != nil {
		updateJob(jobID, "failed", nil, fmt.Sprintf("mkdir frozen: %v", err))
		return
	}

	freezeOut, err := runScript(appDir, "freeze.sh", url, freezeDir)
	if err != nil {
		updateJob(jobID, "failed", map[string]interface{}{
			"step":   "freeze",
			"output": freezeOut,
		}, fmt.Sprintf("freeze failed: %v", err))
		return
	}

	// Step 2: DOM Surgery — extract computed DOM into clean HTML
	surgeryDir := filepath.Join(outputDir, "surgery")
	if err := os.MkdirAll(surgeryDir, 0755); err != nil {
		updateJob(jobID, "failed", nil, fmt.Sprintf("mkdir surgery: %v", err))
		return
	}

	surgeryOut, err := runScript(appDir, "dom-surgery.js", "--input", freezeDir, "--output", surgeryDir)
	if err != nil {
		updateJob(jobID, "failed", map[string]interface{}{
			"step":   "dom-surgery",
			"output": surgeryOut,
		}, fmt.Sprintf("dom-surgery failed: %v", err))
		return
	}

	// Step 3: Style conversion — inline styles → Tailwind classes
	buildDir := filepath.Join(outputDir, "build")
	if err := os.MkdirAll(buildDir, 0755); err != nil {
		updateJob(jobID, "failed", nil, fmt.Sprintf("mkdir build: %v", err))
		return
	}

	convertOut, err := runScript(appDir, "style-to-tailwind.js", "--input", surgeryDir, "--output", buildDir)
	if err != nil {
		updateJob(jobID, "failed", map[string]interface{}{
			"step":   "style-to-tailwind",
			"output": convertOut,
		}, fmt.Sprintf("style-to-tailwind failed: %v", err))
		return
	}

	// Step 4: Quality Gate
	qgDir := filepath.Join(outputDir, "quality")
	cloneURL := "file://" + buildDir
	pagesFile := filepath.Join(freezeDir, "pages.json")

	score, qgResult, err := runQualityCheck(appDir, url, cloneURL, qgDir, pagesFile)
	if err != nil {
		updateJob(jobID, "failed", map[string]interface{}{
			"step":   "quality-gate",
			"output": qgResult,
		}, fmt.Sprintf("quality gate failed: %v", err))
		return
	}

	// Step 5: Decision point
	if score < qualityThreshold {
		updateJob(jobID, "completed", map[string]interface{}{
			"score":    score,
			"buildDir": buildDir,
			"mode":     mode,
			"message":  "Clone passed quality gate",
		}, "")
		return
	}

	// Score too high — try agent fix with retries (only for "refined" mode)
	if mode != "refined" {
		updateJob(jobID, "completed", map[string]interface{}{
			"score":    score,
			"buildDir": buildDir,
			"mode":     mode,
			"message":  fmt.Sprintf("Clone completed with score %.3f (above threshold %.1f) — use mode=refined for agent-assisted improvement", score, qualityThreshold),
		}, "")
		return
	}

	for attempt := 1; attempt <= maxRetries; attempt++ {
		fixResult, fixErr := escalateToAgent(appDir, url, buildDir, qgDir, score, attempt)
		if fixErr != nil {
			updateJob(jobID, "failed", map[string]interface{}{
				"step":    "agent-fix",
				"attempt": attempt,
				"score":   score,
			}, fmt.Sprintf("agent fix failed: %v", fixErr))
			return
		}

		// Re-run quality gate after fix
		qgDirRetry := filepath.Join(outputDir, fmt.Sprintf("quality-retry-%d", attempt))
		newScore, _, qgErr := runQualityCheck(appDir, url, cloneURL, qgDirRetry, pagesFile)
		if qgErr != nil {
			updateJob(jobID, "failed", map[string]interface{}{
				"step":    "quality-recheck",
				"attempt": attempt,
			}, fmt.Sprintf("quality recheck failed: %v", qgErr))
			return
		}

		score = newScore
		if score < qualityThreshold {
			updateJob(jobID, "completed", map[string]interface{}{
				"score":        score,
				"buildDir":     buildDir,
				"attempts":     attempt,
				"agentSummary": fixResult,
				"message":      "Clone passed quality gate after agent fix",
			}, "")
			return
		}
	}

	// Exhausted retries
	updateJob(jobID, "completed", map[string]interface{}{
		"score":    score,
		"buildDir": buildDir,
		"attempts": maxRetries,
		"message":  fmt.Sprintf("Clone completed with score %.3f (above threshold %.1f) after %d retries", score, qualityThreshold, maxRetries),
	}, "")
}

// runQualityCheck executes quality-gate.sh and parses the RMSE score.
func runQualityCheck(appDir, originalURL, cloneURL, outputDir, pagesFile string) (float64, string, error) {
	if err := os.MkdirAll(outputDir, 0755); err != nil {
		return 0, "", fmt.Errorf("mkdir quality: %w", err)
	}

	args := []string{originalURL, cloneURL, outputDir}
	if pagesFile != "" {
		if _, err := os.Stat(pagesFile); err == nil {
			args = append(args, "--pages", pagesFile)
		}
	}

	output, err := runScript(appDir, "quality-gate.sh", args...)
	score := parseRMSEScore(outputDir)

	// quality-gate.sh exits 1 when pages exceed threshold — that's not a fatal error
	if err != nil && score > 0 {
		return score, output, nil
	}

	return score, output, err
}

// parseRMSEScore reads the quality gate report and extracts the worst RMSE.
func parseRMSEScore(outputDir string) float64 {
	reportPath := filepath.Join(outputDir, "report.md")
	data, err := os.ReadFile(reportPath)
	if err != nil {
		return 0
	}

	// Parse RMSE values from the markdown table
	var worst float64
	for _, line := range strings.Split(string(data), "\n") {
		if !strings.HasPrefix(line, "|") {
			continue
		}
		cols := strings.Split(line, "|")
		if len(cols) < 4 {
			continue
		}
		rmseStr := strings.TrimSpace(cols[3])
		var val float64
		if _, err := fmt.Sscanf(rmseStr, "%f", &val); err == nil && val > worst {
			worst = val
		}
	}

	return worst
}

// runScript delegates script execution to the agent via the Agent SDK.
// The agent runs the script in its environment and reports back via callback.
func runScript(appDir, script string, args ...string) (string, error) {
	scriptsDir := filepath.Join(appDir, "tools", "cloner", "scripts")
	scriptPath := filepath.Join(scriptsDir, script)

	// Build the command string for the agent
	var cmdParts []string
	if strings.HasSuffix(script, ".js") {
		cmdParts = append([]string{"node", scriptPath}, args...)
	} else {
		cmdParts = append([]string{"bash", scriptPath}, args...)
	}
	cmdStr := strings.Join(cmdParts, " ")

	task := fmt.Sprintf("Run this command and return the output:\n```\n%s\n```\nReturn the full stdout/stderr output.", cmdStr)

	sdk, err := agent.FromAppConfig(appDir)
	if err != nil {
		return "", fmt.Errorf("load agent SDK for script execution: %w", err)
	}

	result, err := sdk.RunTask(context.Background(), task, agent.TaskContext{
		WorkDir: filepath.Dir(scriptPath),
	}, agent.TaskOptions{
		Name:           "velwebclone-script-" + script,
		TimeoutSeconds: scriptTimeoutSeconds,
	})
	if err != nil {
		return "", err
	}
	if result.Status != "completed" {
		return result.Summary, fmt.Errorf("script %s: agent returned %s: %s", script, result.Status, result.Error)
	}
	return result.Summary, nil
}

// runFixJob escalates a single page fix to the agent.
func runFixJob(jobID, appDir, page string, issues []string, workDir string) {
	updateJob(jobID, "running", nil, "")

	issueDesc := strings.Join(issues, "; ")
	if issueDesc == "" {
		issueDesc = "Visual differences detected"
	}

	task := fmt.Sprintf("Fix the cloned page %q to match the original. Issues: %s", page, issueDesc)

	result, err := runAgentFix(appDir, task, workDir, nil)
	if err != nil {
		updateJob(jobID, "failed", nil, fmt.Sprintf("agent fix failed: %v", err))
		return
	}

	var resultMap map[string]interface{}
	resultJSON, _ := json.Marshal(result)
	json.Unmarshal(resultJSON, &resultMap)

	updateJob(jobID, "completed", resultMap, "")
}
