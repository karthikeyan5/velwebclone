#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# deploy.sh — Deploy a cloned site as a Vel app
# Usage: deploy.sh <site-dir> <app-name> [--vel-dir /path/to/vel]
#
# Creates a Vel app from a static site directory. Copies files, creates
# app.json, and restarts the Vel service.
# ============================================================================

if [[ $# -lt 2 ]]; then
  echo "Usage: deploy.sh <site-dir> <app-name> [--vel-dir /path/to/vel]"
  echo ""
  echo "Deploys a cloned/built site as a Vel app."
  echo ""
  echo "Arguments:"
  echo "  site-dir    Directory containing the built static site"
  echo "  app-name    Name for the Vel app (used in URL path)"
  echo "  --vel-dir   Path to Vel installation (default: /home/claw/vel)"
  echo "  --source    Source URL for metadata (optional)"
  echo ""
  echo "Output: Deployed Vel app accessible at https://<vel-host>/<app-name>/"
  exit 1
fi

SITE_DIR="$1"
APP_NAME="$2"
VEL_DIR="${VEL_DIR:-$HOME/vel}"
SOURCE_URL="unknown"

shift 2
while [[ $# -gt 0 ]]; do
  case "$1" in
    --vel-dir) VEL_DIR="$2"; shift 2 ;;
    --source) SOURCE_URL="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

# Validate inputs
if [[ ! -d "$SITE_DIR" ]]; then
  echo "❌ Site directory not found: $SITE_DIR"
  exit 1
fi

if [[ ! -d "$VEL_DIR" ]]; then
  echo "❌ Vel directory not found: $VEL_DIR"
  exit 1
fi

# Sanitize app name
APP_NAME=$(echo "$APP_NAME" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9-]/-/g; s/--*/-/g; s/^-//; s/-$//')

APP_DIR="$VEL_DIR/apps/$APP_NAME"
TEMPLATE_DIR="$(dirname "$0")/../templates"

echo "🚀 Deploying '$APP_NAME' to Vel ..."

# --- Step 1: Create app directory ---
if [[ -d "$APP_DIR" ]]; then
  echo "  ⚠️  App directory exists, backing up ..."
  BACKUP_DIR="${APP_DIR}.bak.$(date +%s)"
  mv "$APP_DIR" "$BACKUP_DIR"
  echo "  📦 Backup: $BACKUP_DIR"
fi

mkdir -p "$APP_DIR/public"
echo "  📁 Created $APP_DIR"

# --- Step 2: Copy site files ---
echo "  📋 Copying site files ..."
cp -r "$SITE_DIR"/* "$APP_DIR/public/" 2>/dev/null || cp -r "$SITE_DIR"/. "$APP_DIR/public/"

FILE_COUNT=$(find "$APP_DIR/public" -type f | wc -l)
TOTAL_SIZE=$(du -sh "$APP_DIR/public" | cut -f1)
echo "  ✅ Copied $FILE_COUNT files ($TOTAL_SIZE)"

# --- Step 3: Create app.json from template ---
echo "  📝 Creating app.json ..."

DATE=$(date +%Y-%m-%d)

if [[ -f "$TEMPLATE_DIR/app.json" ]]; then
  sed "s|{{APP_NAME}}|$APP_NAME|g; s|{{SOURCE_URL}}|$SOURCE_URL|g; s|{{DATE}}|$DATE|g" \
    "$TEMPLATE_DIR/app.json" > "$APP_DIR/app.json"
else
  cat > "$APP_DIR/app.json" <<EOF
{
  "name": "$APP_NAME",
  "version": "1.0.0",
  "description": "Cloned from $SOURCE_URL on $DATE",
  "public": true,
  "routes": []
}
EOF
fi

echo "  ✅ app.json created"

# --- Step 4: Ensure index.html exists ---
if [[ ! -f "$APP_DIR/public/index.html" ]]; then
  # Check for index.htm or other common names
  for alt in index.htm default.html home.html; do
    if [[ -f "$APP_DIR/public/$alt" ]]; then
      cp "$APP_DIR/public/$alt" "$APP_DIR/public/index.html"
      echo "  📄 Created index.html from $alt"
      break
    fi
  done
fi

# --- Step 5: Restart Vel service ---
echo "  🔄 Restarting Vel service ..."
if command -v systemctl &>/dev/null && systemctl is-active vel.service &>/dev/null; then
  sudo systemctl restart vel.service
  echo "  ✅ Vel service restarted"
elif [[ -f "$VEL_DIR/vel.js" ]] || [[ -f "$VEL_DIR/index.js" ]]; then
  echo "  ⚠️  Vel service not managed by systemd. Restart manually if needed."
else
  echo "  ⚠️  Could not detect Vel service. Restart manually if needed."
fi

# --- Step 6: Determine URL ---
# Try to read vel config for the host
VEL_HOST=""
for config_file in "$VEL_DIR/config.json" "$VEL_DIR/vel.json" "$VEL_DIR/.env"; do
  if [[ -f "$config_file" ]]; then
    VEL_HOST=$(grep -oP '(?:host|domain|DOMAIN|VEL_HOST)["\s:=]+\K[^",\s]+' "$config_file" 2>/dev/null | head -1 || true)
    [[ -n "$VEL_HOST" ]] && break
  fi
done

[[ -z "$VEL_HOST" ]] && VEL_HOST="<vel-host>"

echo ""
echo "✅ Deployment complete!"
echo "   App: $APP_NAME"
echo "   Directory: $APP_DIR"
echo "   Files: $FILE_COUNT ($TOTAL_SIZE)"
echo "   URL: https://$VEL_HOST/$APP_NAME/"
