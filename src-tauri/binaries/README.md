# ffmpeg sidecar (optional)

Media Lite needs `ffmpeg`. It is NOT bundled by default because a static ffmpeg
build (~80 MB) would blow the 15 MB MSIX budget.

To bundle it as a Tauri sidecar:

1. Download a static ffmpeg build for Windows x64 (e.g. gyan.dev "essentials").
2. Place it here, named with the Rust target triple:
   `src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe`
3. Build with the sidecar config merged in:
   `npm run tauri build -- --config src-tauri/tauri.ffmpeg.conf.json`

Without it, FluxKit looks for `ffmpeg.exe` next to its own executable, then on
`PATH`, and the Media Lite screen shows a warning if neither exists.

For the Store package, use `packaging/msix/build-msix.ps1 -WithFfmpeg` instead. It
copies the same file into the MSIX as `ffmpeg.exe` (see packaging/msix/README.md).
