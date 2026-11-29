# winget (optional)

release-kit never opens a pull request to `microsoft/winget-pkgs` on its own. The step in `publish.yml` is **off by default** (`winget-id` empty) and, when enabled, only runs for `stable` releases and defaults to a Komac **dry run** (manifests are uploaded as the workflow artifact `winget-manifests`). A real submission needs the explicit input `winget-submit: true` plus the secret `WINGET_TOKEN`.

The Komac invocation in the workflow is untested against a live winget-pkgs submission (flags `--dry-run`/`--output` depend on the Komac version). Do the first submission by hand.

## First manual submission (once per app)

1. Publish a stable release so `https://github.com/<owner>/<releases-repo>/releases/download/vX.Y.Z/<App>-Setup-x64.exe` exists. winget needs the versioned URL, not `latest`.
2. Install Komac (`winget install RussellBanks.Komac`) and a GitHub token with `public_repo` in `GITHUB_TOKEN`.
3. Create the package: `komac new` (answers: PackageIdentifier `Publisher.App`, version, installer URL, installer type, silent switches, license, short description). Review the generated manifests; run `winget validate <dir>` and `winget install --manifest <dir>` in a Windows Sandbox.
4. Submit **yourself** (`komac new ... --submit` or open the PR from your fork). Wait for the winget-pkgs validation to pass and the PR to be merged.
5. After the merge, set `winget-id: Publisher.App` in the app repo's caller workflow. Later stable releases are then updated with `komac update`; keep `winget-submit: false` until you trust the dry-run output, then switch it to `true` and set the `WINGET_TOKEN` secret (classic PAT, `public_repo`; you create it, release-kit never does).

## Notes

- Unsigned installers can trigger SmartScreen/validation findings in winget-pkgs review; portable zips are listed as `portable` installer type if you prefer that.
- Only the installer/exe URL from `latest.json` is used; the portable zip is not submitted.
