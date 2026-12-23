import type { ProviderKey } from '@/lib/constants';
import { providerError } from '@/lib/ai/providers';

export interface ModelInfo { id: string; name: string }

/**
 * Every chat model a provider offers to this key right now, asked from the provider itself,
 * so new models show up without a new release. A bad key throws the provider's own error.
 */
export async function listModels(provider: ProviderKey, apiKey: string): Promise<ModelInfo[]> {
  const get = async (url: string, headers: Record<string, string> = {}) => {
    const res = await fetch(url, { headers, cache: 'no-store' });
    if (!res.ok) throw providerError(provider, res.status, await res.text().catch(() => res.statusText));
    return res.json();
  };

  if (provider === 'anthropic') {
    // newest first, as the API returns them
    const d = await get('https://api.anthropic.com/v1/models?limit=1000', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });
    return (d.data as { id: string; display_name?: string }[]).map((m) => ({ id: m.id, name: m.display_name || m.id }));
  }

  if (provider === 'openai') {
    const d = await get('https://api.openai.com/v1/models', { Authorization: `Bearer ${apiKey}` });
    return (d.data as { id: string; created?: number }[])
      // the account list also holds voice, image and embedding models, and "pro" ones that do not answer chat requests
      .filter((m) => /^(gpt-|o\d|chatgpt-|ft:)/.test(m.id) && !/(embedding|tts|whisper|audio|realtime|transcribe|image|dall-e|moderation|search|instruct|codex|computer-use|deep-research|-pro(-|$))/.test(m.id))
      .sort((a, b) => (b.created || 0) - (a.created || 0))
      .map((m) => ({ id: m.id, name: m.id }));
  }

  if (provider === 'google') {
    const d = await get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { 'x-goog-api-key': apiKey });
    return (d.models as { name: string; displayName?: string; supportedGenerationMethods?: string[] }[])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && !/(embedding|tts|image|audio|live|aqa)/.test(m.name))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name.replace(/^models\//, '') }))
      .sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  }

  // OpenRouter's list is public, so check the key separately
  if (apiKey) await get('https://openrouter.ai/api/v1/key', { Authorization: `Bearer ${apiKey}` });
  const d = await get('https://openrouter.ai/api/v1/models');
  return (d.data as { id: string; name?: string; created?: number; architecture?: { output_modalities?: string[] } }[])
    .filter((m) => {
      const out = m.architecture?.output_modalities || ['text'];
      return out.includes('text') && !out.includes('image') && !out.includes('audio') && !m.id.endsWith(':batch');
    })
    .sort((a, b) => (b.created || 0) - (a.created || 0))
    .map((m) => ({ id: m.id, name: m.name || m.id }));
}
