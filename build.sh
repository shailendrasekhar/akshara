#!/bin/bash
# Build script for AKSHARA - Creates a standalone Linux application

set -e

echo "🔧 Building AKSHARA standalone application..."

# Ensure we're in the project directory
cd "$(dirname "$0")"

# Clean previous builds
rm -rf build dist

# Build with PyInstaller (from the uv environment, including the dev group)
uv run --group dev pyinstaller \
    --name="akshara" \
    --onefile \
    --windowed \
    --add-data="resources:resources" \
    main.py

echo "✅ Build complete!"
echo "📦 Executable: dist/akshara"
echo ""
echo "To install system-wide, run:"
echo "  sudo ./install.sh"
