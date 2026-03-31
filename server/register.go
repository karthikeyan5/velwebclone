package server

import (
	"fmt"
	"net/http"

	vel "vel/pkg/vel"
)

func init() {
	vel.RegisterApp(vel.AppRegistration{
		Name:     "velwebclone",
		Register: Register,
	})
}

// Register mounts VelWebClone API routes on the server mux.
// Auth is handled by Vel's framework middleware (RequireAuthPaths) for all /api/ routes.
func Register(mux *http.ServeMux, cfg vel.AppConfig) {
	appDir := cfg.Dir

	mux.HandleFunc("/api/velwebclone/clone", func(w http.ResponseWriter, r *http.Request) {
		handleClone(w, r, appDir)
	})
	mux.HandleFunc("/api/velwebclone/quality-gate", func(w http.ResponseWriter, r *http.Request) {
		handleQualityGate(w, r, appDir)
	})
	mux.HandleFunc("/api/velwebclone/fix", func(w http.ResponseWriter, r *http.Request) {
		handleFix(w, r, appDir)
	})
	mux.HandleFunc("/api/velwebclone/status/", func(w http.ResponseWriter, r *http.Request) {
		handleStatus(w, r)
	})

	fmt.Printf("[VelWebClone] Routes registered (appDir=%s)\n", appDir)
}
