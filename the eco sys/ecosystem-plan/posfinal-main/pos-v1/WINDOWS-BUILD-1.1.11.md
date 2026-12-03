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
