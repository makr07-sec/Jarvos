# Desktop icons

Generate the full icon set from a single 1024×1024 PNG:

```bash
npm --prefix ../frontend run tauri icon path/to/icon-1024.png
```

This produces `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.icns` (macOS),
`icon.ico` (Windows) and Android/iOS variants referenced by `tauri.conf.json`.
Archive the source PNG under `00_Ablage/bilder/favicon/<Project>/`.
