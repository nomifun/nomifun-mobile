import { describe, expect, test } from 'bun:test';
import { ASR_KEY, DEFAULT_CHAT_MODEL_KEY, DEFAULT_IMAGE_MODEL_KEY, TTS_KEY, pickClientDefaults } from './defaults';

describe('desktop model preferences', () => {
  test('reads canonical autoSend and preserves both automatic send choices when editing ASR', () => {
    for (const autoSend of [false, true]) {
      const asr = { enabled: true, provider_id: 'provider', model: 'asr-model', language: 'zh', autoSend };
      const defaults = pickClientDefaults({ [ASR_KEY]: asr });
      expect(defaults.asr).toEqual(asr);
      expect({ ...defaults.asr, model: 'another-model' }).toEqual({ ...asr, model: 'another-model' });
      expect(defaults.asr).not.toHaveProperty('auto_send');
    }
  });

  test('omits unset automatic send and rejects malformed canonical preference values', () => {
    expect(pickClientDefaults({ [ASR_KEY]: { enabled: false } }).asr).toEqual({ enabled: false });
    expect(pickClientDefaults({ [ASR_KEY]: { enabled: false, autoSend: 'false' } }).asr).toBeUndefined();
    expect(pickClientDefaults({ [ASR_KEY]: { enabled: true, provider_id: 'half-reference' } }).asr).toBeUndefined();
  });

  test('retains exact model identities and the provider-default TTS voice', () => {
    const ref = { provider_id: 'p', model: 'opaque/model' };
    expect(pickClientDefaults({ [DEFAULT_CHAT_MODEL_KEY]: ref, [DEFAULT_IMAGE_MODEL_KEY]: ref,
      [TTS_KEY]: { ...ref, voice: null } })).toEqual({ chat: ref, imageGeneration: ref, tts: { ...ref, voice: null }, asr: undefined });
  });
});
