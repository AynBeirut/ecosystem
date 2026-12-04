# Windows build handoff — Grabio POS 1.1.11

Branch: `pos-1.1.11-windows`  
Repo: https://github.com/AynBeirut/ecosystem.git  
App path: `the eco sys/ecosystem-plan/posfinal-main/pos-v1`  
Version in `package.json`: `1.1.11`

This Mac cannot produce the Windows installer. Wine and NSIS in the local Electron Builder cache are Intel-only. Build on the Windows machine.

## Build

```bat
cd "the eco sys\ecosystem-plan\posfinal-main\pos-v1"
npm install
npx electron-builder --win nsis
```

Expected file: `dist\Grabio-POS-1.1.11-Setup.exe`

## Verify before anyone uploads it

1. The file name is `Grabio-POS-1.1.11-Setup.exe`.
2. The installed app shows version 1.1.11.
3. If you test against a store, use E-Moove only. Do not pair this machine to Little Hands, Yellow Eco, or another production store.
4. Cash or test tender only. Name the test product `QA-POS-HHMM`.
5. Add one product and confirm it does not reuse an existing local id or replace QA-POS-1723.
6. Do not deploy Cloud Functions from this folder.

## After the exe is verified

Upload is a separate step. Do not commit `dist/`, `node_modules/`, sqlite files, `.env`, pairing files, or the installer.

The public download is not live yet. Storage rules deny anonymous reads of `pos/`, and the 1.1.11 file has not been uploaded. The existing object to keep as the compatibility name is `pos/Grabio-POS-Setup.exe`.

---

## Windows build result — 2026-12-04

Built on Windows 10 x64 from branch `pos-1.1.11-windows` (commit `3f2c460`).

- Toolchain: Node 26.14.0 (LTS), npm 11, electron-builder 24.13.3, Electron 28.3.3.
- Command: `npm install` then `npm run build -- --x64` (NSIS, x64 only — no ARM64, no portable ZIP).
- npm now requires an install-script approval for Electron's postinstall; the
  `allowScripts` field added to `package.json` records that approval. Without it,
  `npm install` skips `electron/install.js`.
- This repo intentionally ignores `package-lock.json` (see `.gitignore`), so
  installs are not lockfile-pinned.

### Artifact

| Field | Value |
| --- | --- |
| File | `dist/Grabio-POS-1.1.11-Setup.exe` |
| Size | 78,245,510 bytes |
| SHA-256 | `A508A770D61F2FDD3B9C1EA7CA908176E8BC64D130439569B76B97B728B66007` |
| App exe version | 1.1.11 (ProductName "Grabio POS", PE machine 0x8664 = x64) |
| Authenticode | NotSigned — no Windows code-signing certificate is configured in this repo |

Executable resource editing ran normally (version resources present); the Mac
workaround that disabled it was not carried over.

### Cart layout refinement — 2026-12-04

The final 1.1.11 rebuild compacts the Current Order footer:

- Discount and tax share one compact control row.
- Grabio Event uses a colored ON/OFF dropdown (`OFF` red, `ON` green).
- Cart rows keep 44px touch targets but use tighter padding and spacing, so
  more order lines remain visible above the fixed footer.
- The refreshed NSIS artifact keeps version 1.1.11 and replaces the earlier
  1.1.11 upload.

The next refinement moves the full order-settings block (discount, tax, total,
event state) into the Online dropdown above the theme choices. This expands the
Current Order list from about 190px to 402px on the verified 1024px-wide
Windows layout. The cart footer now contains only Place Order and Pay Now.
The final SHA-256 is
`A508A770D61F2FDD3B9C1EA7CA908176E8BC64D130439569B76B97B728B66007`.

### Verification performed on the build machine

- `node --test tests/product-creation.test.cjs` — 2/2 pass (fresh ID allocation
  after deletion/concurrent reservations; create never replaces an existing
  product or barcode).
- Silent install (`/S`) registers "Grabio POS 1.1.11"; app launches to the main
  window and stays up.
- Reinstall-over-install preserved `%APPDATA%\Grabio POS` byte-for-byte
  (IndexedDB / Local Storage / databases) and the app relaunched. A true
  1.1.10 → 1.1.11 upgrade could not be tested — no older installer exists on
  this machine.
- Live-tenant pairing and product/refund flows still need a tester with
  E-Moove access (see rules above: E-Moove only, `QA-POS-HHMM` products).

### Publish state

- Uploaded `pos/Grabio-POS-1.1.11-Setup.exe` to
  `market-flow-7b074.firebasestorage.app` (MD5 verified against the local file).
- Updated compatibility object `pos/Grabio-POS-Setup.exe` to the same content.
- The previous (2026-09-25) build was preserved first as
  `pos/archive/Grabio-POS-Setup-backup-2026-09-25-build.exe`.
- Public read of `pos/` is still denied by the **deployed** storage rules
  (HTTP 403). Warning: the `storage.rules` file in the platform repo is stale
  and does not match the deployed ruleset (deployed rules use
  `store-media/{storeId}` with Firestore lookups). Do not deploy that file
  as-is; add a `pos/{filename}` public-read block to the deployed ruleset
  instead.
