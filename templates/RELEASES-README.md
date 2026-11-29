# {{NAME}} - Releases

Download repository for **{{NAME}}**. It contains only release builds, no source code (source: {{SOURCE}}). Releases here are immutable: once published, files never change.

**Latest stable download:** <https://github.com/{{REPO}}/releases/latest/download/{{ASSET}}>

Every release also ships a portable zip (`*-portable-x64.zip`), `SHA256SUMS.txt` and `latest.json` (version, sizes, hashes).

More apps: [jerry-tools](https://github.com/JerryT2T/jerry-tools)

## Unsigned builds - Windows SmartScreen

These builds are not code-signed. Windows SmartScreen may show "Windows protected your PC": click **More info**, then **Run anyway**. To verify your download, compare its hash with `SHA256SUMS.txt` from the same release:

```powershell
Get-FileHash .\{{ASSET}} -Algorithm SHA256
```

Built and published by [release-kit](https://github.com/JerryT2T/release-kit).
