import type { ProviderKey } from '@/lib/constants';

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompleteOpts {
  provider: ProviderKey;
  model: string;
  apiKey: string;
  system?: string;
  messages: ChatMsg[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
}

/** Extra output room for models that think before they answer (thinking counts against the limit). Only what is used is billed. */
const THINKING_ROOM = 8000;

export const PROVIDER_NAME: Record<ProviderKey, string> = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google Gemini', openrouter: 'OpenRouter' };

/**
 * One unified completion call across every supported provider. Uses each
 * vendor's REST endpoint directly so it runs anywhere fetch is available
 * (Node, edge, Cloudflare Workers).
 */
export async function complete(opts: CompleteOpts): Promise<string> {
  const { provider, model, apiKey } = opts;
  if (!apiKey) throw new Error(`Missing API key for ${provider}. Add it in Settings → AI Providers.`);

  switch (provider) {
    case 'openai':
    case 'openrouter':
      return openaiStyle(opts);
    case 'anthropic':
      return anthropic(opts);
    case 'google':
      return google(opts);
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}

/** A provider's error as one readable line, with what to do about it. */
export function providerError(provider: ProviderKey, status: number, raw: string): Error {
  let message = raw;
  try {
    const j = JSON.parse(raw);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    message = e?.metadata?.raw || e?.message || j.message || raw;
  } catch { /* not JSON */ }
  message = String(message).replace(/\s+/g, ' ').slice(0, 300);
  const hint = status === 402 || /credit balance|insufficient_quota|exceeded your current quota|requires more credits|insufficient credits/i.test(message)
    ? 'This account has no credit or quota left. Add credit on the provider’s billing page.'
    : status === 401 || /api key not valid|invalid x-api-key|incorrect api key/i.test(message)
      ? 'The key was not accepted. Copy it again from the provider and save it.'
      : status === 403 ? 'This key is not allowed to do this. Check its permissions with the provider.'
        : status === 404 ? 'This model is not available for your key. Pick another one from the list.'
          : status === 429 ? 'Too many requests right now. Try again in a minute.' : '';
  return new Error(`${PROVIDER_NAME[provider]} error ${status}: ${message}${hint ? ` — ${hint}` : ''}`);
}

async function openaiStyle({ provider, model, apiKey, system, messages, temperature, maxTokens, json }: CompleteOpts) {
  const base = provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1';
  const msgs: ChatMsg[] = system ? [{ role: 'system', content: system }, ...messages] : messages;
  const limit = maxTokens ?? 1600;
  const body: Record<string, unknown> = {
    model,
    messages: msgs,
    temperature: temperature ?? 0.7,
    max_tokens: limit,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  };
  let enlarged = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(provider === 'openrouter'
          ? { 'HTTP-Referer': 'https://klientic.com', 'X-Title': 'Klientic' }
          : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const raw = await safeText(res);
      // newer models refuse some older settings: change what the error names and ask again
      if (res.status === 400) {
        if ('max_tokens' in body && raw.includes('max_completion_tokens')) { delete body.max_tokens; body.max_completion_tokens = limit + THINKING_ROOM; enlarged = true; continue; }
        if ('temperature' in body && raw.includes('temperature')) { delete body.temperature; continue; }
        if ('response_format' in body && raw.includes('response_format')) { delete body.response_format; continue; }
      }
      throw providerError(provider, res.status, raw);
    }
    const data = await res.json();
    if (data.error) throw providerError(provider, Number(data.error.code) || 502, JSON.stringify(data));
    const choice = data.choices?.[0];
    // cut off: a thinking model used up the limit before it finished
    if (choice?.finish_reason === 'length' && !enlarged) {
      enlarged = true;
      body.max_tokens = limit + THINKING_ROOM;
      continue;
    }
    return choice?.message?.content ?? '';
  }
  throw new Error(`${PROVIDER_NAME[provider]} did not accept the request. Pick another model.`);
}

async function anthropic({ model, apiKey, system, messages, maxTokens }: CompleteOpts) {
  // Newer Claude models reject `temperature`, so none is sent. They also think before answering, inside max_tokens.
  const body = {
    model,
    max_tokens: (maxTokens ?? 1600) + THINKING_ROOM,
    ...(system ? { system } : {}),
    messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
  };
  // for models that can decline a request, the API may answer with another Claude model instead
  let fallback = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/.test(model);
  for (;;) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
      },
      body: JSON.stringify(fallback ? { ...body, fallbacks: 'default' } : body),
    });
    if (!res.ok) {
      const raw = await safeText(res);
      if (fallback && res.status === 400 && /fallback|beta/i.test(raw)) { fallback = false; continue; }
      throw providerError('anthropic', res.status, raw);
    }
    const data = await res.json();
    if (data.stop_reason === 'refusal') throw new Error('Claude declined to answer this one. Try another model.');
    return ((data.content || []) as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text || '').join('');
  }
}

async function google({ model, apiKey, system, messages, temperature, maxTokens }: CompleteOpts) {
  const limit = maxTokens ?? 1600;
  for (const max of [limit, limit + THINKING_ROOM]) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
        generationConfig: { temperature: temperature ?? 0.7, maxOutputTokens: max },
      }),
    });
    if (!res.ok) throw providerError('google', res.status, await safeText(res));
    const data = await res.json();
    const answer = data.candidates?.[0];
    if (answer?.finishReason === 'MAX_TOKENS' && max === limit) continue;
    return ((answer?.content?.parts || []) as { text?: string; thought?: boolean }[]).filter((p) => !p.thought).map((p) => p.text || '').join('');
  }
  return '';
}

async function safeText(res: Response) {
  try {
    return (await res.text()).slice(0, 4000);
  } catch {
    return res.statusText;
  }
}

/** Completion that forces a JSON object and parses it (tolerant of code fences). */
export async function completeJSON<T>(opts: CompleteOpts): Promise<T> {
  const raw = await complete({ ...opts, json: opts.provider === 'openai' || opts.provider === 'openrouter' });
  return parseJSON<T>(raw);
}

export function parseJSON<T>(raw: string): T {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const first = s.search(/[[{]/);
  const lastObj = s.lastIndexOf('}');
  const lastArr = s.lastIndexOf(']');
  const last = Math.max(lastObj, lastArr);
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  return JSON.parse(s) as T;
}
