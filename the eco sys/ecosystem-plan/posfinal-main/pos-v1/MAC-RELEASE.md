# Grabio POS direct Mac release

Use only Anwar Abou Hassan's team `H4T4QUZG2B`. GJ is unrelated.
Do not use the Mac App Store certificate/profile to sign direct downloads.
This procedure does not create an iPad or Android application.

## Prerequisites

- A Developer ID Application certificate with its matching private key in the
  local signing keychain. Existing certificates must not be revoked or replaced.
- An Anwar notarization profile stored securely with `xcrun notarytool
  store-credentials`. Enter credentials locally, never in source or chat.
- The release source and backend migration must be reviewed together. As of
  2026-12-03, the workspace warns that web uses Supabase while older POS builds
  use Firebase. Do not publish a binary until pairing and sync work against the
  approved backend. Do not deploy the old Firebase web source to production.

Verify the identity and the chosen profile:

```sh
security find-identity -v -p codesigning
xcrun notarytool history --keychain-profile grabio-pos-anwar
```

The signing identity must be
`Developer ID Application: Anwar Abou Hassan (H4T4QUZG2B)`.
The profile name below is a local convention, not a preconfigured credential.

## Build

From this POS directory, install missing dependencies with `npm ci`, then:

```sh
APPLE_KEYCHAIN_PROFILE=grabio-pos-anwar npm run build:mac
```

The dedicated configuration checks the installed certificate's full Developer ID
name and pins its fingerprint, preventing Electron Builder's App Store certificate
fallback. It requires code signing
and a notarization profile, enables hardened runtime, and excludes local databases,
pairing files and signing secrets. Conflicting Apple ID/API environment overrides
must be cleared so another team's credentials cannot take precedence. Publishing
is disabled by the build command. Windows and Mac App Store configurations are
unchanged.

Expected files for version 1.1.11:

- `dist/Grabio-POS-1.1.11-mac-arm64.dmg`
- `dist/Grabio-POS-1.1.11-mac-x64.dmg`
- Matching ZIP files for both architectures.

## Release checks

For each packaged app, verify the signature, version, architecture and notarization:

```sh
codesign --verify --deep --strict --verbose=2 "dist/mac-arm64/Grabio POS.app"
codesign -dv --verbose=4 "dist/mac-arm64/Grabio POS.app"
spctl --assess --type execute --verbose=4 "dist/mac-arm64/Grabio POS.app"
xcrun stapler validate "dist/mac-arm64/Grabio POS.app"
```

Repeat for the Intel app in `dist/mac/`. Require Anwar's team, version 1.1.11,
the intended architecture, and Gatekeeper acceptance. If a standalone DMG ticket
is required, notarize that DMG and staple/validate it before publication.
Record SHA-256 checksums of the final files.

Check packaged contents for local data or secrets. Test installation/upgrade,
pairing and sync using E-Moove only, with an isolated test profile; never reset
the installed POS database. Verify refunds have zero due and product creation
does not reuse IDs. An Intel build needs an Intel-compatible runtime test.

Upload only verified installers, then enable their download buttons in the
current Supabase web workspace. Keep buttons disabled while artifacts or backend
compatibility are unverified. No public artifacts are produced merely by adding
this configuration.
