const { build } = require('./package.json');
const { execFileSync } = require('node:child_process');

if (!process.env.APPLE_KEYCHAIN_PROFILE) {
    throw new Error(
        'Set APPLE_KEYCHAIN_PROFILE to Anwar\'s verified notarytool profile before building a Mac release.'
    );
}

if (process.env.APPLE_ID || process.env.APPLE_APP_SPECIFIC_PASSWORD || process.env.APPLE_API_KEY ||
    process.env.APPLE_API_KEY_ID || process.env.APPLE_API_ISSUER) {
    throw new Error(
        'Clear Apple ID/API environment overrides; this release uses only the selected Anwar notarytool profile.'
    );
}

const identities = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
    timeout: 15000,
});
const identity = identities.match(
    /^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"Developer ID Application: Anwar Abou Hassan \(H4T4QUZG2B\)"\s*$/m
);
if (!identity) {
    throw new Error(
        'Anwar\'s valid Developer ID Application certificate and private key are missing. Refusing App Store, development, GJ or ad-hoc signing.'
    );
}

module.exports = {
    ...build,
    forceCodeSigning: true,
    files: [
        ...build.files,
        '!**/*.{sqlite,sqlite3,db,db3,p12,pfx,p8,key,pem,provisionprofile}',
        '!**/pairing*.json',
        '!**/.env*',
        '!**/*serviceAccount*.json',
        '!**/*service-account*.json',
    ],
    mac: {
        ...build.mac,
        identity: identity[1],
        type: 'distribution',
        hardenedRuntime: true,
        entitlements: 'build/entitlements.mac.plist',
        entitlementsInherit: 'build/entitlements.mac.plist',
        notarize: process.env.APPLE_KEYCHAIN_PROFILE ? {} : { teamId: 'H4T4QUZG2B' },
        artifactName: 'Grabio-POS-${version}-mac-${arch}.${ext}',
    },
};
