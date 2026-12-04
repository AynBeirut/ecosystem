const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../electron-builder.mac.cjs'), 'utf8');

function loadConfig(identities, env = { APPLE_KEYCHAIN_PROFILE: 'test-profile' }) {
    const context = {
        module: { exports: {} },
        process: { env },
        require(name) {
            if (name === './package.json') return require('../package.json');
            assert.equal(name, 'node:child_process');
            return { execFileSync: () => identities };
        },
    };
    vm.runInNewContext(source, context);
    return context.module.exports;
}

test('Mac release refuses App Store and other-team identities instead of falling back', () => {
    for (const name of [
        'Apple Distribution: Anwar Abou Hassan (H4T4QUZG2B)',
        'Developer ID Application: GJ PROPERTIES INVESTMENTS L.L.C (WZ457A25J7)',
        'Apple Development: Anwar Abou Hassan (H4T4QUZG2B)',
    ]) {
        assert.throws(
            () => loadConfig(`  1) ${'A'.repeat(40)} "${name}"\n  1 valid identities found\n`),
            /Refusing App Store, development, GJ or ad-hoc signing/
        );
    }
});

test('Mac release pins the verified Developer ID fingerprint even when App Store identity is first', () => {
    const config = loadConfig(
        `  1) ${'A'.repeat(40)} "Apple Distribution: Anwar Abou Hassan (H4T4QUZG2B)"\n` +
        `  2) ${'B'.repeat(40)} "Developer ID Application: Anwar Abou Hassan (H4T4QUZG2B)"\n`
    );
    assert.equal(config.mac.identity, 'B'.repeat(40));
    assert.equal(Object.keys(config.mac.notarize).length, 0);
});

test('Mac release refuses missing notarization profile and conflicting Apple credentials', () => {
    assert.throws(() => loadConfig('', {}), /Set APPLE_KEYCHAIN_PROFILE/);
    assert.throws(
        () => loadConfig('', { APPLE_KEYCHAIN_PROFILE: 'test-profile', APPLE_ID: 'other-account' }),
        /Clear Apple ID\/API/
    );
});
