import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchLiveQuota, parseUserStatusResponse, QUOTA_FALLBACK_GUIDANCE } from '../.test-dist/server/quotaClient.js';

test('parseUserStatusResponse groups shared quota pools dynamically with stable keys', () => {
  const mkPayload = (geminiFrac, claudeFrac) => ({
    userStatus: {
      email: 'TestUser@example.com',
      name: 'Test User',
      planStatus: {
        planInfo: { planName: 'Pro', teamsTier: 'TEAMS_TIER_PRO' },
        availablePromptCredits: 500,
        availableFlowCredits: 100,
      },
      cascadeModelConfigData: {
        clientModelConfigs: [
          {
            label: 'Gemini 4 Neon (High)',
            modelId: 'gemini-4-neon-high',
            quotaInfo: { remainingFraction: geminiFrac, resetTime: '2026-12-02T11:36:21Z' },
          },
          {
            label: 'Gemini 4 Hydrogen (Medium)',
            modelId: 'gemini-4-hydrogen-medium',
            quotaInfo: { remainingFraction: geminiFrac, resetTime: '2026-12-02T11:36:21Z' },
          },
          {
            label: 'Orchestrator (Neon)',
            modelId: 'gemini-pro-orchestrator-neon',
            quotaInfo: { remainingFraction: geminiFrac, resetTime: '2026-12-02T11:36:21Z' },
          },
          {
            label: 'Claude Opus 5.5 (High)',
            modelId: 'claude-opus-5-5-high',
            quotaInfo: { remainingFraction: claudeFrac, resetTime: '2026-12-02T14:27:10Z' },
          },
        ],
      },
    },
  });

  const snap1 = parseUserStatusResponse(mkPayload(0.4, 1.0));
  const snap2 = parseUserStatusResponse(mkPayload(0.32, 0.9));

  assert.equal(snap1.account?.email, 'TestUser@example.com');
  assert.equal(snap1.account?.planName, 'Pro');
  assert.equal(snap1.groups.length, 2);
  assert.equal(snap1.groups[0].remainingPercent, 40);
  assert.equal(snap1.groups[0].models.length, 3);
  assert.equal(snap1.groups[1].remainingPercent, 100);

  // Pool keys must remain identical even after remainingFraction changes.
  assert.equal(snap1.groups[0].key, snap2.groups[0].key);
  assert.equal(snap1.groups[1].key, snap2.groups[1].key);
});

test('parseUserStatusResponse recognizes versionless Gemini 4 codenames in group labels', () => {
  const snapWithOrch = parseUserStatusResponse({
    userStatus: {
      email: 'vless@example.com',
      cascadeModelConfigData: {
        clientModelConfigs: [
          { label: 'Gemini Neon (High)', modelId: 'gemini-4-neon-high', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Gemini Hydrogen (Medium)', modelId: 'gemini-4-hydrogen-medium', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Gemini Helium (XHigh)', modelId: 'gemini-4-helium-xhigh', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Orchestrator (Neon)', modelId: 'gemini-pro-orchestrator-neon', quotaInfo: { remainingFraction: 0.5 } },
        ],
      },
    },
  });
  assert.equal(snapWithOrch.groups[0].label, 'Gemini 4 / Orchestrator');

  const snapNoOrch = parseUserStatusResponse({
    userStatus: {
      email: 'vless@example.com',
      cascadeModelConfigData: {
        clientModelConfigs: [
          { label: 'Gemini Neon (High)', modelId: 'gemini-4-neon-high', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Gemini Hydrogen (Medium)', modelId: 'gemini-4-hydrogen-medium', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Gemini Helium (XHigh)', modelId: 'gemini-4-helium-xhigh', quotaInfo: { remainingFraction: 0.5 } },
        ],
      },
    },
  });
  assert.equal(snapNoOrch.groups[0].label, 'Gemini 4 系列');

  // Pool keys must remain identical when GetUserStatus omits "4" from Gemini 4 codenames
  const snapVersioned = parseUserStatusResponse({
    userStatus: {
      email: 'vless@example.com',
      cascadeModelConfigData: {
        clientModelConfigs: [
          { label: 'Gemini 4 Neon (High)', modelId: 'gemini-4-neon-high', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Gemini 4 Hydrogen (Medium)', modelId: 'gemini-4-hydrogen-medium', quotaInfo: { remainingFraction: 0.5 } },
          { label: 'Gemini 4 Helium (XHigh)', modelId: 'gemini-4-helium-xhigh', quotaInfo: { remainingFraction: 0.5 } },
        ],
      },
    },
  });
  assert.equal(snapVersioned.groups[0].key, snapNoOrch.groups[0].key);
});

test('fetchLiveQuota returns unavailable with Settings -> Models guidance when env missing or HTTP fails', async () => {
  const missing = await fetchLiveQuota({ lsAddress: '', csrfToken: '' });
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.guidance, QUOTA_FALLBACK_GUIDANCE);

  const failed = await fetchLiveQuota({
    lsAddress: '127.0.0.1:9999',
    csrfToken: 'tok',
    fetchImpl: async () => new Response('fail', { status: 503, statusText: 'Service Unavailable' }),
  });
  assert.equal(failed.status, 'unavailable');
  assert.match(failed.errorMessage ?? '', /503/);
  assert.equal(failed.guidance, QUOTA_FALLBACK_GUIDANCE);
});
