<#
  release-kit local fallback. COPY this file into an app repo (scripts/release-local.ps1) and set the defaults below.
  Use it when the release workflow cannot run (no Actions minutes / runner offline / workflow failed).

  Checks out the tag's commit in a temp worktree, runs the repo's build command there, collects the
  output files and calls release-kit's publish-local.mjs with your own `gh` login.

  Example:
    pwsh scripts/release-local.ps1 -Tag alpha/v0.15.0
    pwsh scripts/release-local.ps1 -Tag stable/v1.2.0 -BuildCommand 'npm ci; npm run dist' -DistDir dist
#>
param(
  [Parameter(Mandatory)][string]$Tag,                      # source tag, e.g. alpha/v0.15.0
  [string]$AppId        = 'CHANGE-ME',                     # repo id, e.g. hll-overlay
  [string]$DisplayName  = 'CHANGE ME',
  [string]$ReleaseRepo  = 'JerryT2T/CHANGE-ME-releases',
  [string]$BuildCommand = 'npm ci; npm run dist',          # run inside the worktree
  [string]$DistDir      = 'dist',                          # relative to the worktree
  [string]$Files        = '*',                             # comma separated globs, each must match
  [string]$KitRef       = 'v1',                            # release-kit ref for publish-local.mjs
  [string]$KitPath      = '',                              # optional local release-kit checkout (offline)
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
if ($Tag -notmatch '^(alpha|beta|stable)/v(\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?)$') { throw "Tag must look like alpha|beta|stable/vX.Y.Z, got '$Tag'" }
$channel = $Matches[1]; $version = $Matches[2]
$repoRoot = (git rev-parse --show-toplevel).Trim()
$commit   = (git -C $repoRoot rev-parse "$Tag^{commit}").Trim()
$srcRepo  = (gh repo view --json nameWithOwner -q .nameWithOwner).Trim()
Write-Host "release-local: $srcRepo $Tag -> $commit ($channel $version)"

$wt = Join-Path ([IO.Path]::GetTempPath()) ("release-local-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
git -C $repoRoot worktree add --detach $wt $commit | Out-Null
try {
  Push-Location $wt
  Invoke-Expression $BuildCommand
  if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { throw "Build command failed with exit code $LASTEXITCODE" }
  Pop-Location
  $dist = Join-Path $wt $DistDir
  if (-not (Test-Path $dist)) { throw "Build produced no '$DistDir' folder" }

  if ($KitPath) { $script = Join-Path $KitPath 'scripts/publish-local.mjs' }
  else {
    $script = Join-Path ([IO.Path]::GetTempPath()) "release-kit-$KitRef-publish-local.mjs"
    Invoke-WebRequest "https://raw.githubusercontent.com/JerryT2T/release-kit/$KitRef/scripts/publish-local.mjs" -OutFile $script
  }
  if ($DryRun) { Write-Host "DryRun: would publish $dist via $script"; Get-ChildItem $dist | Select-Object Name, Length; return }
  node $script publish --app $AppId --name $DisplayName --repo $ReleaseRepo --channel $channel --version $version `
    --source-repo $srcRepo --source-tag $Tag --source-commit $commit --dir $dist --files $Files --brand-dir (Join-Path $wt 'brand')
  if ($LASTEXITCODE -ne 0) { throw "publish-local failed ($LASTEXITCODE)" }
}
finally {
  if ((Get-Location).Path -like "$wt*") { Pop-Location }
  git -C $repoRoot worktree remove --force $wt 2>$null
}
