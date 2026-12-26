import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const repoRoot = process.cwd();

function loadScripts(relPaths) {
    const windowObj = {
        TextEncoder,
        TextDecoder,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        crypto: globalThis.crypto,
        URL,
        URLSearchParams
    };
    windowObj.window = windowObj;
    windowObj.self = windowObj;
    windowObj.globalThis = windowObj;
    const context = vm.createContext(windowObj);
    for (const rel of relPaths) {
        const code = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
        vm.runInContext(code, context, { filename: rel });
    }
    return context;
}

test('G1: only the setting parent can change study.appControls, setter can only tighten, and extra keys pass through losslessly', async () => {
    const ctx = loadScripts([
        'js/shared/study_model.js',
        'js/nanah_sync_adapter.js',
        'js/nanah_managed_live_policy.js'
    ]);
    const Adapter = ctx.FilterTubeNanahAdapter;
    const Policy = ctx.FilterTubeNanahManagedLivePolicy;

    const keysA = await Adapter.createManagedNanahSigningKeyPair({ keyId: 'parent-a-key', keyVersion: 1 });
    const keysB = await Adapter.createManagedNanahSigningKeyPair({ keyId: 'parent-b-key', keyVersion: 1 });

    let state = {
        schemaVersion: 4,
        activeProfileId: 'child-1',
        profiles: {
            'parent-a': { id: 'parent-a', type: 'account' },
            'parent-b': { id: 'parent-b', type: 'account' },
            'child-1': {
                id: 'child-1',
                type: 'child',
                parentProfileId: 'parent-a',
                study: {
                    version: 1,
                    activePackIds: [],
                    customFutureFlag: { keep: true }
                }
            }
        }
    };

    const io = {
        exportV3: async () => ({}),
        importV3: async () => ({ ok: true }),
        loadProfilesV4: async () => JSON.parse(JSON.stringify(state)),
        saveProfilesV4: async (next) => {
            state = JSON.parse(JSON.stringify(next));
            return { ok: true, profilesV4: state };
        }
    };
    ctx.FilterTubeIO = io;

    const makeLink = (parentId, keys) => ({
        linkId: `link-${parentId}`,
        type: 'managed_link',
        mode: 'managed_link',
        enabled: true,
        localRole: 'replica',
        remoteRole: 'source',
        remoteDeviceId: `dev-${parentId}`,
        sourceDeviceId: `dev-${parentId}`,
        targetDeviceId: 'dev-child',
        sourceProfileId: parentId,
        targetProfileId: 'child-1',
        managedPublicKeyId: keys.managedPublicKeyId,
        managedKeyVersion: 1,
        managedPublicKeyJwk: keys.managedPublicKeyJwk || keys.publicKeyJwk,
        sourcePublicKeyId: keys.managedPublicKeyId,
        sourceKeyVersion: 1,
        keyVersion: 1,
        sourcePublicKeyJwk: keys.managedPublicKeyJwk || keys.publicKeyJwk,
        policy: {
            sourceProfileId: parentId,
            targetProfileId: 'child-1',
            allowedScopes: ['time_limits']
        }
    });

    const linkA = makeLink('parent-a', keysA);
    const linkB = { ...makeLink('parent-b', keysB), localParentProfileId: 'parent-a' };

    const firstControls = {
        version: 1,
        enabled: true,
        appRules: [{ packageName: 'com.instagram.android', appliesIn: 'always' }],
        surfaceRules: [{ surface: 'instagram.reels', action: 'blockOpen', appliesIn: 'always' }],
        focusShield: {
            surfaceRules: [{ platform: 'INSTAGRAM', surface: 'REELS', action: 'DAILY_LIMIT', dailyReelCap: 10 }]
        },
        iosScreenTimeToken: 'opaque-token-123'
    };

    const stableJson = (value) => {
        if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
        if (value && typeof value === 'object') {
            return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
        }
        return JSON.stringify(value === undefined ? null : value);
    };
    const buildPolicyHash = (env) => {
        const seed = {
            linkId: env.linkId,
            scope: env.scope,
            targetProfileId: env.targetProfileId,
            sourceProfileId: env.sourceProfileId,
            sourceDeviceId: env.sourceDeviceId,
            targetDeviceId: env.targetDeviceId,
            payload: env.payload
        };
        const source = JSON.stringify(stableJson(seed));
        let hash = 0;
        for (let i = 0; i < source.length; i += 1) hash = ((hash << 5) - hash + source.charCodeAt(i)) | 0;
        return `remote-managed-policy-${Math.abs(hash).toString(16)}`;
    };

    const sign = async (parentId, keys, controls, revision) => {
        const env = {
            type: 'filtertube_managed_policy',
            schema: 'filtertube.nanah.managed_policy.v1',
            envelopeId: `env-${parentId}-${revision}`,
            linkId: `link-${parentId}`,
            scope: 'study',
            mode: 'replace',
            sourceDeviceId: `dev-${parentId}`,
            targetDeviceId: 'dev-child',
            sourceProfileId: parentId,
            targetProfileId: 'child-1',
            sourcePublicKeyId: keys.managedPublicKeyId,
            sourceKeyVersion: 1,
            keyVersion: 1,
            revision,
            issuedAt: 1797000000000 + revision * 1000,
            payload: {
                scope: 'study',
                replace: true,
                activePackIds: [],
                extra: { appControls: controls, customFutureFlag: { keep: true } }
            }
        };
        env.policyHash = buildPolicyHash(env);
        return Adapter.signManagedPolicyEnvelope(env, keys.privateKeyJwk);
    };

    const applyVerified = async (env, link) => {
        const sig = await Adapter.verifyManagedNanahPolicyIntegritySignature(env, link);
        assert.equal(sig.verified, true, JSON.stringify(sig));
        return Adapter.applyManagedPolicyEnvelope(env, {
            localDeviceId: 'dev-child',
            trustedLink: link,
            profiles: state.profiles,
            verifyManagedPolicySignature: () => sig
        });
    };

    // Parent A sets study.appControls for the first time -> stamped with setByParentId: 'parent-a'
    const envA1 = await sign('parent-a', keysA, firstControls, 1);
    const resA1 = await applyVerified(envA1, linkA);
    assert.equal(resA1.accepted, true, JSON.stringify(resA1));
    assert.equal(state.profiles['child-1'].study.appControls.setByParentId, 'parent-a');
    assert.equal(state.profiles['child-1'].study.appControls.iosScreenTimeToken, 'opaque-token-123');
    assert.deepEqual(state.profiles['child-1'].study.customFutureFlag, { keep: true });

    // Second parent B tries to change study.appControls -> refused
    const envB = await sign('parent-b', keysB, { ...firstControls, enabled: false }, 2);
    await assert.rejects(() => applyVerified(envB, linkB), /Another parent set this study appControls/);

    // Same parent A tries to loosen (raise dailyReelCap 10 -> 25) -> refused
    const envALoosen = await sign('parent-a', keysA, {
        ...firstControls,
        setByParentId: 'parent-a',
        focusShield: {
            surfaceRules: [{ platform: 'INSTAGRAM', surface: 'REELS', action: 'DAILY_LIMIT', dailyReelCap: 25 }]
        }
    }, 3);
    await assert.rejects(() => applyVerified(envALoosen, linkA), /Managed study appControls can only tighten/);

    // Same parent A tightens (lowers dailyReelCap 10 -> 5) -> accepted
    const envATighten = await sign('parent-a', keysA, {
        ...firstControls,
        setByParentId: 'parent-a',
        focusShield: {
            surfaceRules: [{ platform: 'INSTAGRAM', surface: 'REELS', action: 'DAILY_LIMIT', dailyReelCap: 5 }]
        }
    }, 4);
    const resA2 = await applyVerified(envATighten, linkA);
    assert.equal(resA2.accepted, true);
    assert.equal(state.profiles['child-1'].study.appControls.focusShield.surfaceRules[0].dailyReelCap, 5);

    // Live policy builder carries appControls inside study payload extra
    const livePolicy = Policy.create({
        normalizeString: v => (typeof v === 'string' ? v.trim() : ''),
        safeObject: v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}),
        safeArray: v => (Array.isArray(v) ? v : []),
        getProfilesRoot: () => state,
        getLocalProfileContext: () => ({ activeProfileId: 'child-1', profileId: 'child-1', activeProfile: state.profiles['child-1'], profile: state.profiles['child-1'] })
    });
    const outgoing = livePolicy.buildPayload('study', state, { sourceProfileId: 'child-1' });
    assert.equal(outgoing.extra.appControls.setByParentId, 'parent-a');
    assert.equal(outgoing.extra.appControls.iosScreenTimeToken, 'opaque-token-123');
});

test('G2: StudyChildReport preserves appControlsAccessibilityOffAt round-trip', () => {
    const ctx = loadScripts(['js/shared/ask_parent.js']);
    const Ask = ctx.FilterTubeAskParent;
    const now = 1797000000000;
    const offAt = now - 60_000;

    const raw = Ask.reportJson({
        childProfileId: 'child-1',
        generatedAt: now,
        dayMinutes: { '2026-12-12': 25 },
        appControlsAccessibilityOffAt: offAt
    });
    assert.equal(raw.appControlsAccessibilityOffAt, offAt);

    const parsed = Ask.reportFrom(raw);
    assert.ok(parsed);
    assert.equal(parsed.appControlsAccessibilityOffAt, offAt);

    const noOff = Ask.reportFrom(Ask.reportJson({ childProfileId: 'child-1', generatedAt: now }));
    assert.equal(noOff.appControlsAccessibilityOffAt, null);
});

test('a parent rule that asks for a reason before opening an app cannot be dropped', () => {
    const { FilterTubeStudyModel: Model } = loadScripts(['js/shared/study_model.js']);
    const rules = extra => ({ setByParentId: 'mum', focusShield: { breathingRules: [{
        packageName: 'com.example.app', pauseSeconds: 15, grantMinutes: 10, appliesIn: ['ALWAYS'], ...extra }] } });
    assert.equal(Model.appControlsTighter(rules({ askReasonBeforeOpen: true }), rules({}), 1000), false);
    assert.equal(Model.appControlsTighter(rules({ askReasonBeforeOpen: true }), rules({ askReasonBeforeOpen: true }), 1000), true);
    assert.equal(Model.appControlsTighter(rules({}), rules({ askReasonBeforeOpen: true }), 1000), true);
});
