# FluxKit MSIX packaging

Tauri bundles MSI/NSIS, not MSIX, so the Store package is built here from the plain
release exe plus the Explorer context-menu DLL (`shell-ext/`).

## What's in the package

| File | Purpose |
|---|---|
| `fluxkit.exe` | The app (`tauri build --no-bundle`; the UI is embedded) |
| `fluxkit_shell.dll` | `IExplorerCommand` COM class: **Open with FluxKit** in the Windows 11 context menu for any file or folder |
| `Assets/*.png` | Tile and Store logos copied from `src-tauri/icons` |
| `AppxManifest.xml` | Filled from the template in this folder |

How "Open with FluxKit" works:
1. Explorer loads the DLL in `dllhost.exe`.
2. On click, the DLL starts `fluxkit.exe` (through the `fluxkit` app execution alias, so it keeps package identity) with the selected paths.
3. If FluxKit is already open, the single-instance plugin sends the paths to that window instead.
4. The files appear in Smart Drop.

Capabilities: only `runFullTrust`, which every Win32 app needs. There is no `broadFileSystemAccess`.

## Prerequisites (Windows 11 x64)

- Node.js 20+, Rust stable with `x86_64-pc-windows-msvc`
- Visual Studio 2022 Build Tools: "Desktop development with C++"
- Windows 11 SDK, including **App Certification Kit** (provides `makeappx`, `signtool`, `appcert`)

## Build

Local test package, self-signed:

```powershell
.\packaging\msix\build-msix.ps1 -Sign
```

Then trust the dev certificate once (elevated) and install. The script prints both commands:

```powershell
Import-Certificate -FilePath .\target-msix\FluxKit-dev.cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople
Add-AppxPackage -Path .\target-msix\FluxKit_0.1.0.0_x64.msix
```

Store upload: use the values from Partner Center > Product management > Product identity. Leave the package unsigned; the Store signs it.

```powershell
.\packaging\msix\build-msix.ps1 -IdentityName "<Package/Identity/Name>" -Publisher "<Package/Identity/Publisher>" -PublisherDisplayName "<Publisher display name>"
```

Other options:
- `-Arch arm64` builds an ARM64 package (default `x64`), e.g. for Windows on Apple silicon VMs or Snapdragon PCs. Output: `FluxKit_<version>_<arch>.msix`.
- `-SkipBuild` repacks existing outputs.
- `-WithFfmpeg` bundles `src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe` as `ffmpeg.exe`. It's about 80 MB, so the size check becomes a warning.
- The version comes from `src-tauri/tauri.conf.json` with `.0` appended (Store rule).

## Validate

```powershell
# Elevated PowerShell: the same automated checks the Store runs
.\packaging\msix\validate-msix.ps1 -Path .\target-msix\FluxKit_0.1.0.0_x64.msix
```

Manual checks after `Add-AppxPackage`:
1. Start > FluxKit opens with Mica, and Settings > Personalization > Colors switches its theme.
2. Right-click a few images and a folder in Explorer. **Open with FluxKit** appears without "Show more options". FluxKit opens Smart Drop with those files. Doing it again while FluxKit is open reuses the window.
3. Image Studio > Extract text works (Windows OCR, needs a language pack with OCR).
4. Presets survive a restart (they're stored in the package's private AppData).
5. Uninstall with `Get-AppxPackage *FluxKit* | Remove-AppxPackage`. The context menu entry disappears.

## Icons

`app-icon.png` (repo root, 1024px) is the source. After changing it:
`npm run tauri icon app-icon.png`, then regenerate `packaging/msix/assets/` (unplated taskbar sizes) and rebuild.
The build makes `resources.pri` with `makepri` so Windows finds those variants.

## Submit to the Microsoft Store

1. Partner Center > Apps and games > New product > MSIX or PWA app > reserve the name **FluxKit**.
2. Product management > Product identity: copy `Package/Identity/Name`, `Package/Identity/Publisher` and `Package/Properties/PublisherDisplayName`.
3. Build both architectures with those values, unsigned (the Store signs them):
   ```powershell
   $id = @{ IdentityName = "<Name>"; Publisher = "<Publisher>"; PublisherDisplayName = "<PublisherDisplayName>" }
   .\packaging\msix\build-msix.ps1 @id -Arch x64
   .\packaging\msix\build-msix.ps1 @id -Arch arm64
   ```
4. Start a submission and fill it from `store-listing.md`. Upload both `.msix` files from `target-msix\` under Packages.
5. Under the restricted capability prompt, paste the `runFullTrust` justification from `store-listing.md`.
6. Each later release: bump `version` in `src-tauri/tauri.conf.json` (the Store rejects a repeat version), rebuild, new submission.
