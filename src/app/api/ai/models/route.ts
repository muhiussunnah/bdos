import { auth, bad, ok } from '@/lib/api';
import { listModels } from '@/lib/ai/models';
import { PROVIDERS, type ProviderKey } from '@/lib/constants';

export const runtime = 'edge';

/** The provider's current models, for the key typed in Settings or else the saved one. */
export async function POST(req: Request) {
  const ctx = await auth();
  if (ctx instanceof Response) return ctx;
  const { supabase, userId } = ctx;

  const { provider, apiKey } = await req.json().catch(() => ({})) as { provider?: ProviderKey; apiKey?: string };
  if (!provider || !PROVIDERS.some((p) => p.key === provider)) return bad('Unknown provider');

  let key = apiKey?.trim() || '';
  if (!key) {
    const { data } = await supabase.from('user_secrets').select('api_key').eq('owner_id', userId).eq('provider', provider).maybeSingle();
    key = data?.api_key || '';
  }
  if (!key && provider !== 'openrouter') return ok({ models: [], needsKey: true });

  try {
    return ok({ models: await listModels(provider, key) });
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'Could not load the models', 502);
  }
}
