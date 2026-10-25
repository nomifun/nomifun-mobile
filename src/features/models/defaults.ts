import type { ClientDefaults, ModelRef, SpeechToTextConfig, TextToSpeechConfig } from './types';

export const DEFAULT_CHAT_MODEL_KEY = 'nomi.defaultModel';
export const DEFAULT_IMAGE_MODEL_KEY = 'models.default.imageGeneration';
export const TTS_KEY = 'tools.textToSpeech';
export const ASR_KEY = 'tools.speechToText';

function asModelRef(value: unknown): ModelRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const providerId = typeof raw.provider_id === 'string' ? raw.provider_id : '';
  const model = typeof raw.model === 'string' ? raw.model : '';
  if (!providerId || !model) return undefined;
  return { provider_id: providerId, model };
}

function asTextToSpeechConfig(value: unknown): TextToSpeechConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const ref = asModelRef(raw);
  if (!ref) return undefined;
  const voice =
    raw.voice === undefined || raw.voice === null
      ? null
      : typeof raw.voice === 'string'
        ? raw.voice
        : undefined;
  if (voice === undefined) return undefined;
  return { ...ref, voice };
}

function asSpeechToTextConfig(value: unknown): SpeechToTextConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.enabled !== 'boolean') return undefined;
  const providerId =
    raw.provider_id === undefined || raw.provider_id === null
      ? undefined
      : typeof raw.provider_id === 'string' && raw.provider_id.trim()
        ? raw.provider_id
        : undefined;
  const model =
    raw.model === undefined || raw.model === null
      ? undefined
      : typeof raw.model === 'string' && raw.model.trim()
        ? raw.model
        : undefined;
  // The backend validates this as an optional pair. Do not expose a half
  // reference as a selectable current value.
  if ((providerId && !model) || (!providerId && model)) return undefined;
  const language =
    raw.language === undefined || raw.language === null
      ? undefined
      : typeof raw.language === 'string'
        ? raw.language
        : undefined;
  if (raw.language !== undefined && raw.language !== null && language === undefined) {
    return undefined;
  }
  const autoSend =
    raw.autoSend === undefined || raw.autoSend === null
      ? undefined
      : typeof raw.autoSend === 'boolean'
        ? raw.autoSend
        : undefined;
  if (raw.autoSend !== undefined && raw.autoSend !== null && autoSend === undefined) {
    return undefined;
  }
  return {
    enabled: raw.enabled,
    ...(providerId && model ? { provider_id: providerId, model } : {}),
    ...(language === undefined ? {} : { language }),
    ...(autoSend === undefined ? {} : { autoSend: autoSend }),
  };
}
export function pickClientDefaults(map: Record<string, unknown> | undefined): ClientDefaults {
  if (!map) return {};
  const tts = map[TTS_KEY];
  const asr = map[ASR_KEY];
  return {
    chat: asModelRef(map[DEFAULT_CHAT_MODEL_KEY]),
    imageGeneration: asModelRef(map[DEFAULT_IMAGE_MODEL_KEY]),
    tts: asTextToSpeechConfig(tts),
    asr: asSpeechToTextConfig(asr),
  };
}
