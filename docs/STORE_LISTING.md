# Store listing — {{PROJECT_NAME}}

Stub checklists for the Play Store, App Store, and desktop distribution. Fill before submitting.

## Google Play

- [ ] App name, short (80) + full (4000) description
- [ ] Feature graphic 1024×500, icon 512×512
- [ ] Phone + tablet screenshots
- [ ] Content rating questionnaire
- [ ] Data safety form (what you collect + why)
- [ ] Privacy policy URL (host on `helveticlabs.org`)
- [ ] Target API level meets current Play requirement
- [ ] Signed AAB uploaded to internal track via `fastlane android internal`

## Apple App Store

- [ ] App name, subtitle, promotional text, description, keywords
- [ ] Icon 1024×1024, screenshots per device class
- [ ] Privacy nutrition labels (App Privacy)
- [ ] Privacy policy URL
- [ ] Export-compliance answer
- [ ] Build to TestFlight via `fastlane ios beta`, then submit for review

## Desktop

- [ ] macOS: signed + notarized `.dmg`/`.app`
- [ ] Windows: code-signed `.msi`/`.exe`
- [ ] Linux: `.AppImage` / `.deb`
- [ ] Auto-update endpoint configured (Tauri updater) if used
- [ ] Publish the `desktop-release.yml` GitHub Release draft

## Assets

Keep source art (icons, screenshots) under `00_Ablage/bilder/` and the favicon/icon source under
`00_Ablage/bilder/favicon/<Project>/`.
