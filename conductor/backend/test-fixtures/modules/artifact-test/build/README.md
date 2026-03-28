# Build Artifacts Test Fixtures

This directory contains test fixtures for build artifact packaging and integrity verification.

## Files

- **build.sh** - Mock build script (not executed during tests)
- **test-binary** - Generated during integration tests (not in git)
- **test-config.json** - Generated during integration tests (not in git)

## How It Works

The integration test (`test-integration.ts`, Test 3.8) generates these artifact files:

```bash
echo "test binary content v1.0.0" > build/test-binary
echo '{"version": "1.0.0", "config": "test"}' > build/test-config.json
```

Then tests:
1. **Packaging** - Artifacts included in `.netapp` tarball
2. **Checksumming** - Artifacts have xxHash64 checksums
3. **Import** - Artifacts extracted to correct location
4. **Audit** - Integrity verification detects tampering/missing files

## Why Not Committed?

These files are generated (not committed) to follow the principle that **build artifacts should not be in source control**, even for test fixtures.

The integration test generates them on demand and cleans up after.
