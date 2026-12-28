# Contributing

Start with Node.js 22 or 24, a clean checkout, `npm ci` and `npm test`. Optional WAV tests run when the audio virtual environment is installed. For a change to the analyzer, run `npm run build:audio` and verify the WAV tests actually ran.

1. Reproduce the issue with synthetic inputs. Include the operating system, DAW and Node versions, access mode, expected behavior and minimal steps. Do not attach real sessions or raw diagnostics.
2. Keep unknown tools in full mode until they are explicitly reviewed. Provide a regression test for behavior and failure paths. Run `npm run catalog` after schema changes.
3. Deliberately add any new public file to `scripts/public-files.txt`, one relative path per line, sorted. Review `git diff --cached` and run `npm run check:release`. Keep generated data, SDKs, personal notes, recordings and credentials out of Git.
4. Update CHANGELOG and document compatibility. Real-host tests belong on a stopped disposable song. Describe the actual environment and any skipped steps.

## Live tests are destructive

`npm test` uses fixtures and mocked hosts. The separate `npm run test:live` talks directly to the bridge outside the MCP modes and can edit a song. Only on a dedicated profile with a disposable saved song, set `STUDIO_MCP_LIVE_TEST=disposable` for that invocation. Do not run during a session. Inspect the resulting mixer state manually. Never enable live tests in hosted CI.

## Release checklist

Check the manifest and the exact archive from a clean checkout. Test demo, stdio modes and analyzer. Use a candidate tag until real host tests pass. Document known issues and any device reinstall or snapshot migration. Publish release notes for users who watch Releases.

For Windows native work follow [the build guide](docs/WINDOWS.md). Keep generated binaries and SDK checkouts outside the index. Run CTest, validator, the reference meter script and the complete Inspector suite with both native fixtures and Python present. Verify each component with the dedicated test namespace. Use `npm run check:release -- --history` before pushing from a full clone.
