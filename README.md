# release-kit

Shared release publishing for JerryT2T apps: a public reusable GitHub Actions workflow, a local fallback publisher that does exactly the same, and the conventions every download page relies on.

- `.github/workflows/publish.yml` - reusable: hash, `latest.json`, draft -> upload -> publish into the app's releases repo
- `.github/workflows/promote.yml` - reusable: flip an existing release to beta/stable without rebuilding
- `scripts/publish-local.mjs` - the single implementation (the workflows call it); runs locally with your `gh` login
- `scripts/release-local.ps1` - template for app repos: build from the tag's commit, then publish locally
- `scripts/new-releases-repo.mjs`, `scripts/enable-immutable.mjs` - create / harden a releases repo
- `docs/winget.md` - optional winget submission

## Contract

**Repos.** Public source repo -> hosts its own releases. Private source repo -> public `JerryT2T/<repo>-releases` (no source, README, immutable releases on). Private source repos get tags + CHANGELOG only, no Release objects.

**Tags.** Source repo: `alpha/vX.Y.Z`, `beta/vX.Y.Z`, `stable/vX.Y.Z`. Releases repo: one release per version, tag `vX.Y.Z`. alpha/beta -> prerelease; stable -> full release; it becomes "latest" only when its version is higher (SemVer) than the repo's current latest release, otherwise latest stays untouched. In a same-repo setup the tag is created on the built source commit (`--target`).

**Assets** (versionless names, always):

| file | when |
|---|---|
| `<App>-Setup-x64.exe` | app has an installer |
| `<App>-x64.exe` | single-exe app |
| `<App>-portable-x64.zip` | always |
| `SHA256SUMS.txt` | always, `<sha256>  <name>` per line |
| `latest.json` | always |

**Brand kit.** An app repo may carry `brand/icon.png` (512x512) and `brand/promo.jpg` (1200x630 detail image, also `.png`/`.webp`). Every publish into a dedicated releases repo mirrors them to `brand/` on its default branch (input `brand-path` / `--brand-path` for a shared releases repo, e.g. `brand/<app-id>`), so download pages and the hub read the current icon from the public repo. Unchanged files are not rewritten; a failed mirror never fails the release. By hand: `publish-local.mjs brand --repo o/r [--brand-dir brand] [--brand-path brand]`.

**Download links** (stable): `https://github.com/<owner>/<releases-repo>/releases/latest/download/<asset>`. Version, size and hash come from `latest.json` (`.../releases/latest/download/latest.json`). winget uses versioned URLs.

**latest.json**

```json
{ "schema": 1, "app": "<repo-id>", "name": "<Display Name>", "version": "0.15.0",
  "channel": "alpha|beta|stable", "tag": "v0.15.0", "sourceRepo": "JerryT2T/<repo>",
  "sourceCommit": "<sha>", "publishedAt": "<ISO>", "notesUrl": "<release html url>",
  "assets": [ { "name": "X-Setup-x64.exe", "kind": "installer|exe|portable|other",
                "size": 123, "sha256": "<hex>", "url": "<versioned download url>" } ] }
```

### Immutable releases - what this means for promotion

Verified on a scratch repo (GitHub, November 2026), immutable releases enabled:

| action on a **published** release | allowed |
|---|---|
| upload / replace / delete assets | **no** (HTTP 422) |
| edit `prerelease` flag, "latest", notes, title | **yes** |
| delete the release | yes, but the tag name stays burned |
| tag moves | no |

Drafts stay fully mutable, which is why publish = draft -> upload -> verify -> publish. Consequences:

1. **Promotion = flip the flag** (`prerelease=false`, latest). No rebuild, binaries and hashes untouched.
2. The `latest.json` *asset* of a promoted release still says the channel it was built as. So the authoritative current state lives in two places: the release's `prerelease` flag (API) and the mutable pointer files **`channels/<channel>.json` on the releases repo's default branch** (`https://raw.githubusercontent.com/<owner>/<releases-repo>/main/channels/stable.json`), rewritten on every publish and promote with the correct `channel`. Updaters/websites that need the channel read the pointer (or the API flag); `releases/latest/download/latest.json` is correct for "newest stable" because `latest` only ever points at stable.
   **Branch:** for a dedicated `*-releases` repo the pointer is committed to its default branch. When the releases repo *is* the source repo (public app hosting its own releases) writing to `main` would bypass PRs and break under branch protection, so the pointer goes to the orphan branch **`release-channels`** (created on first use): `https://raw.githubusercontent.com/<owner>/<repo>/release-channels/channels/stable.json`. Override with input `pointer-branch` (workflow) / `--pointer-branch` / `RK_POINTER_BRANCH` (local). `publish-local.mjs pointer --repo o/r --channel alpha --manifest m.json [--pointer-branch b]` writes a pointer by hand; `RK_DRY_RUN=true` only prints the target.
3. A published version can never be repaired. Re-running publish with identical content is a no-op success; different content under a published version fails ("bump the version").

## Using the workflow

Build job uploads an artifact, then calls publish. Public app repo (GitHub-hosted runners):

```yaml
name: release
on:
  push:
    tags: ['alpha/v*', 'beta/v*', 'stable/v*']
permissions:
  contents: read
jobs:
  build:
    runs-on: windows-latest          # private repo: runs-on: [self-hosted, windows]
    outputs:
      channel: ${{ steps.meta.outputs.channel }}
      version: ${{ steps.meta.outputs.version }}
    steps:
      - uses: actions/checkout@v4
      - id: meta
        shell: bash
        run: |
          echo "channel=${GITHUB_REF_NAME%%/*}" >> "$GITHUB_OUTPUT"
          echo "version=${GITHUB_REF_NAME#*/v}" >> "$GITHUB_OUTPUT"
      - run: npm ci && npm run dist   # your build; must produce the versionless asset names
      - uses: actions/upload-artifact@v4
        with:
          name: dist
          path: dist/*
          if-no-files-found: error
  publish:
    needs: build
    uses: JerryT2T/release-kit/.github/workflows/publish.yml@v1
    with:
      app-id: my-app
      display-name: My App
      release-repo: JerryT2T/my-app-releases
      channel: ${{ needs.build.outputs.channel }}
      version: ${{ needs.build.outputs.version }}
      source-tag: ${{ github.ref_name }}
      source-commit: ${{ github.sha }}
      artifact-name: dist
      files: |
        MyApp-Setup-x64.exe
        MyApp-portable-x64.zip
      # runs-on: '["self-hosted","windows"]'   # private repo: keep publishing on your own runner too
    secrets:
      RELEASES_TOKEN: ${{ secrets.RELEASES_TOKEN }}
```

Private repo: set `runs-on: [self-hosted, windows]` on `build` (and `runs-on: '["self-hosted","windows"]'` for publish; the runner needs Node 20 and `gh` - Node is installed by the workflow). Never attach a self-hosted runner to a public repo.

**publish.yml inputs:** `app-id`, `display-name`, `release-repo`, `channel`, `version`, `source-tag`, `source-commit`, `artifact-name` (all required); `files` (globs, each must match, default `*`), `notes`, `winget-id` (empty = off), `winget-submit` (default false), `runs-on` (JSON, default `"ubuntu-latest"`; applies to the publish job only - the optional winget job always runs on `ubuntu-latest` because it uses the Komac Linux binary and only reads public data), `pointer-branch` (branch for `channels/<channel>.json`; empty = default branch of a dedicated releases repo, `release-channels` when the releases repo is the caller repo), `kit-ref` (default `v1`). **Secrets:** `RELEASES_TOKEN` (required), `WINGET_TOKEN` (optional). **Outputs:** `tag`, `url`, `noop`.

**promote.yml** inputs: `release-repo`, `version`, `to` (`beta`|`stable`, default stable), `runs-on`, `pointer-branch` (same meaning as in publish.yml), `kit-ref`; secret `RELEASES_TOKEN`. Trigger it from a `workflow_dispatch` or from the `stable/vX.Y.Z` tag workflow when that version already exists as prerelease.

Same-repo releases (source repo = releases repo) can pass `RELEASES_TOKEN: ${{ secrets.GITHUB_TOKEN }}` with `permissions: contents: write` in the caller; this is how the kit is self-tested.

### RELEASES_TOKEN (you create it, the kit never does)

1. GitHub -> Settings -> Developer settings -> Fine-grained tokens -> Generate.
2. Resource owner `JerryT2T`; repository access: only the releases repos (`*-releases`).
3. Permissions: **Contents: Read and write** (releases, assets, pointer files). Metadata read is implicit.
4. Expiry: 1 year; calendar reminder.
5. Per app repo: `gh secret set RELEASES_TOKEN --repo JerryT2T/<source-repo>` (paste the token).

## Local fallback (mandatory)

If the workflow cannot run, the release is built and uploaded from this PC with the same code:

```powershell
pwsh scripts/release-local.ps1 -Tag alpha/v0.15.0      # in the app repo (copy of templates from this repo)
node release-kit/scripts/publish-local.mjs promote --repo JerryT2T/my-app-releases --version 0.15.0 --to stable
```

**When `ship` must use it instead of the workflow:** the tag workflow run is not `in_progress` within **10 minutes** of the tag push (queued/never started - no minutes, runner offline), the run fails with a billing/quota/"account is locked" message, or the run failed for an infrastructure reason and a re-run does not start. Check with `gh run list --workflow release.yml --limit 1`. Because publishing is idempotent and refuses to change published versions, running local after a half-finished workflow is safe (a leftover draft is replaced). A genuine build failure is not a reason to go local - fix the code.

## Update standard

New apps and existing apps at their next larger change use **Velopack** (native apps) or **electron-updater** (Electron), fed from the releases repo. Requirement from the owner: *"nur wenn das so auch richtig gut funktioniert, denn wir haben logiken, dass je nach konto login rechten man bei einigen apps sich bestimmte updates wie alpha ziehen darf usw."* So the updater must support **per-account channel access**: the app decides from the signed-in user's rights which channel it follows (Velopack channel / electron-updater `channel`) and never offers channels the account may not have. Existing account-gated updaters (Verse app, Starscape, Data Uploader feed) stay as they are. Prerelease assets are public in the releases repo; channel gating is a UX/policy layer in the app, not secrecy - never put confidential builds in a public releases repo.

## Unsigned builds - text block for READMEs and download pages

> **Unsigned builds.** These binaries are not code-signed. Windows SmartScreen may show "Windows protected your PC": click **More info**, then **Run anyway**. Verify your download against `SHA256SUMS.txt` of the same release:
> `Get-FileHash .\<file> -Algorithm SHA256` (PowerShell) - the hash must equal the line in `SHA256SUMS.txt`.

## New releases repo

```powershell
node scripts/new-releases-repo.mjs --app my-app --name "My App" --asset MyApp-Setup-x64.exe
node scripts/enable-immutable.mjs JerryT2T/my-app-releases      # or: gh api -X PUT repos/JerryT2T/my-app-releases/immutable-releases
```

## Versioning of this repo

Consume `@v1` (moving major tag). Breaking changes go to `v2`.
