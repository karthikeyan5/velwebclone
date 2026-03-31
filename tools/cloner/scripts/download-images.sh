#!/usr/bin/env bash
set -euo pipefail

# download-images.sh — Download all images from images.json into a target dir
# Usage: download-images.sh <images.json> <output-dir>

IMAGES_JSON="$1"
OUTPUT_DIR="$2"

if [[ -z "$IMAGES_JSON" || -z "$OUTPUT_DIR" ]]; then
  echo "Usage: download-images.sh <images.json> <output-dir>"
  exit 1
fi

mkdir -p "$OUTPUT_DIR"

TOTAL=$(jq length "$IMAGES_JSON")
echo "📥 Downloading $TOTAL images..."

COUNT=0
FAILED=0

jq -r '.[] | "\(.url)\t\(.filename)"' "$IMAGES_JSON" | while IFS=$'\t' read -r img_url filename; do
  output_file="$OUTPUT_DIR/$filename"
  
  if [[ -f "$output_file" ]]; then
    COUNT=$((COUNT + 1))
    continue
  fi
  
  if curl -sL --max-time 15 -o "$output_file" "$img_url" 2>/dev/null; then
    # Verify it's actually an image (not an HTML error page)
    file_type=$(file -b --mime-type "$output_file" 2>/dev/null || echo "unknown")
    file_size=$(stat -c%s "$output_file" 2>/dev/null || echo "0")
    if [[ "$file_type" != image/* ]]; then
      rm -f "$output_file"
      echo "  ⚠️  $filename — not an image ($file_type)"
      FAILED=$((FAILED + 1))
    elif [[ "$file_size" -lt 100 ]]; then
      rm -f "$output_file"
      echo "  ⚠️  $filename — empty/corrupt (${file_size} bytes)"
      FAILED=$((FAILED + 1))
    else
      echo "  ✅ $filename (${file_size} bytes)"
    fi
  else
    echo "  ❌ $filename — download failed"
    FAILED=$((FAILED + 1))
  fi
done

DOWNLOADED=$(ls "$OUTPUT_DIR" 2>/dev/null | wc -l)
echo ""
echo "Done: $DOWNLOADED images in $OUTPUT_DIR"
