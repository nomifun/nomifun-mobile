import { describe, expect, test } from 'bun:test';

import {
  capabilityDraftFromResponse, capabilityInputFromDraft, changeCapabilityProtocol,
  emptyCapabilityDraft, patchCapabilityDraft,
} from './advanced';
import { applyDiscoveredCapability, discoverySnapshot } from './protocol-discovery';
import { capabilitySupportsTrait, usableModelRefs } from './selectors';
import type { ProviderModelCapabilityInput, ProviderModelCapabilityResponse, ProviderResponse } from './types';
import { capabilityInput, modelInput } from './wire';

const capability: ProviderModelCapabilityResponse = {
  task: 'chat', traits: ['vision_input'], protocol: 'openai.responses', connection_role: 'default',
  input_constraints: { image_input: false }, allow_cross_origin_credentials: false,
  provider_params: {}, created_at: 1, updated_at: 2,
};

describe('desktop Chat input constraints', () => {
  test('preserves explicit deny and allow in full model replacement and edit roundtrips', () => {
    for (const imageInput of [undefined, false, true]) {
      const row = { ...capability, input_constraints: imageInput === undefined ? undefined : { image_input: imageInput } };
      const serialized = capabilityInput(capabilityInputFromDraft(capabilityDraftFromResponse(row))!);
      if (imageInput === undefined) expect(serialized).not.toHaveProperty('input_constraints');
      else expect(serialized.input_constraints).toEqual({ image_input: imageInput });
      const toggled = modelInput({ model: 'configured-model', enabled: false, capabilities: [row] });
      expect(toggled.capabilities[0].input_constraints).toEqual(row.input_constraints);
      expect(toggled.enabled).toBe(false);
      expect(toggled.capabilities[0]).not.toHaveProperty('health');
    }
  });

  test('strict input serialization excludes unknown constraint fields and normalizes empty objects', () => {
    const withUnknown = { ...capability, input_constraints: { image_input: false, retired: true } };
    expect(capabilityInput(withUnknown).input_constraints).toEqual({ image_input: false });
    expect(capabilityInput({ ...capability, input_constraints: {} })).not.toHaveProperty('input_constraints');
  });

  test('image input can be reset without changing protocol, traits or parameter ownership', () => {
    const denied = patchCapabilityDraft({ ...emptyCapabilityDraft('chat'), protocol: 'openai.responses' }, {
      inputConstraints: { image_input: false },
    });
    expect(capabilityInputFromDraft(denied)?.input_constraints).toEqual({ image_input: false });
    expect(denied.transportSource).toBe('blank');
    expect(capabilityInputFromDraft(patchCapabilityDraft(denied, { inputConstraints: undefined })))
      .not.toHaveProperty('input_constraints');
    expect(changeCapabilityProtocol(denied, 'anthropic.messages').inputConstraints).toEqual({ image_input: false });
  });

  test('discovery cannot author or clear user input constraints', () => {
    for (const imageInput of [undefined, false, true]) {
      const current = { ...emptyCapabilityDraft('chat'), protocol: 'openai.responses',
        inputConstraints: imageInput === undefined ? undefined : { image_input: imageInput } };
      const definition = { model: 'exact-model', capabilities: [current] };
      const tested: ProviderModelCapabilityInput = { task: 'chat', protocol: 'anthropic.messages', connection_role: 'default',
        input_constraints: { image_input: imageInput !== true } };
      const updated = applyDiscoveredCapability(definition, discoverySnapshot(definition.model, current), tested);
      expect(updated.capabilities[0].inputConstraints).toEqual(current.inputConstraints);
      const edited = { ...definition, capabilities: [patchCapabilityDraft(current, { inputConstraints: { image_input: imageInput !== true } })] };
      expect(applyDiscoveredCapability(edited, discoverySnapshot(definition.model, current), tested)).toBe(edited);
    }
  });

  test('selectors honor explicit image denial while retaining text, audio and technical support', () => {
    const provider: ProviderResponse = {
      provider_id: 'p', platform: 'custom', name: 'Custom', base_url: 'https://provider.test/v1', auth_scheme: 'bearer',
      has_credentials: true, enabled: true, sort_order: 0, created_at: 1, updated_at: 2,
      models: [{ provider_id: 'p', model: 'limited', enabled: true, sort_order: 0, capabilities: [capability], created_at: 1, updated_at: 2 }],
    };
    expect(usableModelRefs([provider], 'chat', ['vision_input'])).toEqual([]);
    expect(usableModelRefs([provider], 'chat', ['audio_input'], ['function_calling'])).toEqual([{ provider_id: 'p', model: 'limited' }]);
    expect(usableModelRefs([provider], 'chat')).toHaveLength(1);
    expect(capabilitySupportsTrait({ ...capability, input_constraints: undefined }, 'vision_input')).toBe(true);
    expect(capabilitySupportsTrait({ ...capability, input_constraints: { image_input: true } }, 'vision_input')).toBe(true);
    expect(capabilitySupportsTrait({ ...capability, protocol: 'unknown', input_constraints: { image_input: true } }, 'vision_input')).toBe(false);
  });
});
