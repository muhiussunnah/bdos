import { auth, bad, ok } from '@/lib/api';
import { writeReplyDraft, saveReplyDraft, NoAIKeyError } from '@/lib/ai/replyDraft';
import { draftOf } from '@/lib/threads';
import type { Message } from '@/lib/types';

export const runtime = 'edge';

/**
 * The AI draft for one incoming email: the stored one, or a new one.
 * `force` = the person pressed "Draft with AI" / "Rewrite". Never sends anything.
 */
export async function POST(req: Request) {
  const ctx = await auth();
  if (ctx instanceof Response) return ctx;
  const { supabase, userId } = ctx;

  const { messageId, force } = await req.json().catch(() => ({})) as { messageId?: string; force?: boolean };
  if (!messageId) return bad('messageId is required');
  const { data } = await supabase.from('messages').select('*').eq('id', messageId).eq('owner_id', userId).maybeSingle();
  const msg = data as Message | null;
  if (!msg || msg.direction !== 'inbound') return bad('Message not found', 404);

  if (!force) {
    const stored = draftOf(msg);
    if (stored) return ok({ draft: stored.body, check: stored.check });
    if ((msg.ai_meta as { draft_skip?: boolean } | null)?.draft_skip) return ok({ draft: null, check: '' });
  }
  try {
    const draft = await writeReplyDraft(supabase, userId, msg, !!force);
    await saveReplyDraft(supabase, messageId, draft);
    return ok({ draft: draft?.body || null, check: draft?.check || '' });
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'Could not write a draft', e instanceof NoAIKeyError ? 428 : 502);
  }
}
