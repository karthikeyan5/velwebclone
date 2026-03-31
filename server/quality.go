package server

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"vel/pkg/agent"
)

// runQualityGateJob runs the quality gate comparison as an async job.
func runQualityGateJob(jobID, appDir, originalURL, cloneURL, outputDir string) {
	updateJob(jobID, "running", nil, "")

	score, output, err := runQualityCheck(appDir, originalURL, cloneURL, outputDir, "")
	if err != nil {
		updateJob(jobID, "failed", map[string]interface{}{
			"output": output,
		}, fmt.Sprintf("quality gate failed: %v", err))
		return
	}

	passed := score < qualityThreshold
	updateJob(jobID, "completed", map[string]interface{}{
		"score":     score,
		"passed":    passed,
		"threshold": qualityThreshold,
		"reportDir": outputDir,
	}, "")
}

// escalateToAgent calls the Agent SDK to fix quality issues in a cloned site.
func escalateToAgent(appDir, originalURL, workDir, diffDir string, rmseScore float64, attempt int) (agent.TaskResult, error) {
	sdk, err := agent.FromAppConfig(appDir)
	if err != nil {
		return agent.TaskResult{}, fmt.Errorf("load agent SDK: %w", err)
	}

	// Gather context files from workDir
	files := discoverEditableFiles(workDir)

	// Build references
	refs := map[string]string{
		"original_url": originalURL,
		"rmse_score":   fmt.Sprintf("%.3f", rmseScore),
	}

	// Include diff image path if available
	diffImage := filepath.Join(diffDir, "diff", "index_diff.png")
	if _, err := os.Stat(diffImage); err == nil {
		refs["diff_image"] = diffImage
	}

	// Build previous attempts context
	var prevAttempts []agent.AttemptSummary
	if attempt > 1 {
		for i := 1; i < attempt; i++ {
			prevAttempts = append(prevAttempts, agent.AttemptSummary{
				Attempt:   i,
				Action:    "agent fix",
				Result:    "quality gate still failing",
				DiffScore: rmseScore,
			})
		}
	}

	ctx := context.Background()
	result, err := sdk.RunTask(ctx, "Fix the cloned page to match the original", agent.TaskContext{
		WorkDir:          workDir,
		Files:            files,
		References:       refs,
		PreviousAttempts: prevAttempts,
	}, agent.TaskOptions{
		Name:           "velwebclone-clone-fix",
		TimeoutSeconds: 600,
	})
	if err != nil {
		return result, fmt.Errorf("agent task failed: %w", err)
	}

	if result.Status == "failed" || result.Status == "timeout" {
		return result, fmt.Errorf("agent returned status %s: %s", result.Status, result.Error)
	}

	return result, nil
}

// runAgentFix runs a direct agent fix task (used by the /fix endpoint).
func runAgentFix(appDir, task, workDir string, prevAttempts []agent.AttemptSummary) (agent.TaskResult, error) {
	sdk, err := agent.FromAppConfig(appDir)
	if err != nil {
		return agent.TaskResult{}, fmt.Errorf("load agent SDK: %w", err)
	}

	files := discoverEditableFiles(workDir)

	ctx := context.Background()
	return sdk.RunTask(ctx, task, agent.TaskContext{
		WorkDir:          workDir,
		Files:            files,
		PreviousAttempts: prevAttempts,
	}, agent.TaskOptions{
		Name:           "velwebclone-fix",
		TimeoutSeconds: 600,
	})
}

// discoverEditableFiles recursively finds HTML, CSS, and JS files in a directory for agent context.
func discoverEditableFiles(dir string) []agent.ContextFile {
	var files []agent.ContextFile

	filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}

		relPath, err := filepath.Rel(dir, path)
		if err != nil {
			return nil
		}

		name := d.Name()
		var desc string
		editable := false

		switch {
		case hasAnySuffix(name, ".html", ".htm"):
			desc = "HTML page"
			editable = true
		case hasAnySuffix(name, ".css"):
			desc = "Stylesheet"
			editable = true
		case hasAnySuffix(name, ".js"):
			desc = "JavaScript file"
		case name == "pages.json":
			desc = "Crawl data"
		default:
			return nil
		}

		files = append(files, agent.ContextFile{
			Path:        relPath,
			Description: desc,
			Editable:    editable,
		})
		return nil
	})

	return files
}

func hasAnySuffix(s string, suffixes ...string) bool {
	for _, suffix := range suffixes {
		if len(s) >= len(suffix) && s[len(s)-len(suffix):] == suffix {
			return true
		}
	}
	return false
}
