# Self-hosted runner

Private source repos build on a self-hosted Windows runner on the maintainer's PC (repo-level runners `pc-<name>`, labels `self-hosted,windows,x64`; StarOrga is on the Free plan so its runner is repo-level on Verse-Companion-App). Never attach a self-hosted runner to a public repo.

Installer: `P:\packages\actions-runner\install-runners.ps1` (self-elevating, verifies runner SHA256, Windows services, idempotent).

Services run as NETWORK SERVICE and only see machine-wide tools; install per-build tools in the workflow (setup-node/setup-dotnet/rustup) or machine-wide.

Runner offline / no minutes / failed workflow: use the local fallback `scripts/release-local.ps1`.

Status: `gh api repos/<o>/<r>/actions/runners`.
