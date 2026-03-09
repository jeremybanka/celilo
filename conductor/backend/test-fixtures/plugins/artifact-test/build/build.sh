#!/bin/bash
# Mock build script for integration testing
# This script is not actually executed during tests
echo "Building test artifacts..."
echo "test binary content" > build/test-binary
echo '{"config": "test"}' > build/test-config.json
echo "Build complete"
