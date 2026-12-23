import { NextResponse, after } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { getReceivedEmail, htmlToText, sendersFrom } from '@/lib/email/resend';
import { resolveAI, knowledgeFor } from '@/lib/ai/resolve';
import { completeJSON } from '@/lib/ai/providers';
import { classifyPrompt } from '@/lib/ai/prompts';
import { writeReplyDraft, saveReplyDraft, isAutomatedMail } from '@/lib/ai/replyDraft';
import { brandProfileOf } from '@/lib/brandProfile';
import { rsvpFromSubject, RSVP_LABEL } from '@/lib/meetings';
import { routeOne } from '@/lib/replyRouting';
import { applyDeliveryProblem, resendLastEvent, type SentMessage } from '@/lib/deliverability';
import type { Project, Lead, LeadData, Message, ReplyCategory } from '@/lib/types';

export const runtime = 'edge';

/**
 * Resend inbound webhook (`email.received`).
 *
 * Replies to the user's sending address (e.g. support@klientic.com) are
 * received by Resend and pushed here. We:
 *   1. work out which Klientic user owns the recipient address,
 *   2. fetch the full message from Resend with THAT user's API key — this
 *      doubles as authentication: a forged event can never resolve to a real
 *      email in the owner's account (a Svix signature check runs too when
 *      RESEND_WEBHOOK_SECRET is set),
 *   3. link it to the matching lead, store it in the Inbox,
 *   4. let the agent classify it right away (best effort),
 *   5. after answering Resend, draft a reply for a person to check (never sent from here).
 */

interface ReceivedEvent {
  type: string;
  data: { email_id: string; from: string; to: string[]; received_for?: string[]; subject?: string; message_id?: string; attachments?: { filename: string }[] };
}

/** `email.bounced` / `email.complained` for an email we sent */
interface DeliveryEvent {
  type: 'email.bounced' | 'email.complained';
  data: { email_id: string; to?: string[]; bounce?: { type?: string; subType?: string; message?: string } };
}

interface Classification {
  category: ReplyCategory; confidence: number; needs_human: boolean; summary: string;
}

const ignore = (reason: string) => NextResponse.json({ ok: true, ignored: reason });

export async function POST(req: Request) {
  const raw = await req.text();

  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (secret) {
    const valid = await verifySvix(raw, req.headers, secret).catch(() => false);
    if (!valid) return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let event: ReceivedEvent;
  try { event = JSON.parse(raw); } catch { return NextResponse.json({ error: 'Bad JSON' }, { status: 400 }); }
  if ((event?.type === 'email.bounced' || event?.type === 'email.complained') && event.data?.email_id) {
    return deliveryEvent(event as unknown as DeliveryEvent, !!secret);
  }
  if (event?.type !== 'email.received' || !event.data?.email_id) return ignore('not an inbound email event');

  const admin = createAdminClient();
  const emailId = event.data.email_id;
  const recipients = [...(event.data.to || []), ...(event.data.received_for || [])].map((a) => extractAddress(a));

  // 1. which user owns the recipient address? (forwarded mail: the original address is in received_for / To)
  const { data: settingsRows } = await admin.from('user_settings').select('owner_id, from_name, from_email, data');
  const match = pickOwner((settingsRows || []) as { owner_id: string; from_name: string | null; from_email: string | null; data: Record<string, unknown> | null }[], recipients);
  if (!match) return ignore('no user with this sending address');
  const owner = match.owner;
  // the identity that received it → replies go out from the same address
  const receivedAt = match.email || recipients[0] || null;

  // 2. fetch the full email with the owner's key (also proves the event is genuine)
  const { data: secretRow } = await admin.from('user_secrets').select('api_key').eq('owner_id', owner).eq('provider', 'resend').maybeSingle();
  const apiKey = secretRow?.api_key || process.env.RESEND_API_KEY || '';
  if (!apiKey) return ignore('owner has no Resend key');
  const mail = await getReceivedEmail(apiKey, emailId).catch(() => null);
  if (!mail) return ignore('email not found in owner account');

  // de-dupe (Resend retries webhooks)
  const { data: dup } = await admin.from('messages').select('id').eq('owner_id', owner).eq('provider_message_id', emailId).maybeSingle();
  if (dup) return NextResponse.json({ ok: true, duplicate: true, messageId: dup.id });

  const sender = extractAddress(mail.from || event.data.from || '');
  if (!sender) return ignore('no sender');
  // never loop on our own bounces / auto-replies from ourselves
  if (recipients.includes(sender)) return ignore('self-addressed');
  // a mail provider asking to confirm a forwarder to Klientic (Hostinger, Gmail …) is kept in the
  // Inbox, so the confirmation link can be opened without the Resend dashboard
  const forwarderCheck = isForwarderConfirmation(mail.subject || event.data.subject || '');
  // skip machine mail that is never a prospect reply (DMARC aggregate reports,
  // mailer-daemon bounces, newsletter blasts to the support address)
  if (!forwarderCheck && isAutomatedSender(sender, mail.subject || event.data.subject || '')) return ignore('automated sender');

  const body = (mail.text && mail.text.trim()) || htmlToText(mail.html || '') || '(empty message)';
  const subject = mail.subject || event.data.subject || null;
  const attachments = (mail.attachments || []).map((a) => a.filename).filter(Boolean);
  const rfcId = mail.message_id || event.data.message_id || null;

  // the same email reaching us twice (sent to two of our forwarded mailboxes, or forwarded twice):
  // same Message-ID, or same sender + subject + text within two hours
  if (rfcId) {
    const { data: same } = await admin.from('messages').select('id').eq('owner_id', owner).eq('direction', 'inbound').eq('ai_meta->>message_id', rfcId).limit(1);
    if (same?.length) return NextResponse.json({ ok: true, duplicate: true, messageId: same[0].id });
  }
  {
    let q = admin.from('messages').select('id, body').eq('owner_id', owner).eq('direction', 'inbound').eq('from_email', sender)
      .gte('created_at', new Date(Date.now() - 2 * 3600000).toISOString());
    q = subject ? q.eq('subject', subject) : q.is('subject', null);
    const { data: recent } = await q.limit(20);
    const same = (recent || []).find((m) => String(m.body || '').slice(0, 2000) === body.slice(0, 2000));
    if (same) return NextResponse.json({ ok: true, duplicate: true, messageId: same.id });
  }

  // 3. which lead / project is this a reply to? exact address first, then the address we
  //    wrote to, a lead address quoted in the reply, the organisation's domain, the subject
  const ownRow = (settingsRows || []).find((r) => r.owner_id === owner);
  const own = [...new Set([...sendersFrom(ownRow).map((s) => s.email.toLowerCase()), ...recipients])];
  const route = forwarderCheck
    ? { leadId: null, projectId: null, how: null }
    : await routeOne(admin, owner, { sender, subject, body, receivedAt, own }).catch(() => ({ leadId: null, projectId: null, how: null }));
  let lead: Lead | null = null;
  if (route.leadId) {
    const { data } = await admin.from('leads').select('*').eq('id', route.leadId).maybeSingle();
    lead = (data as Lead | null) || null;
  }

  let projectId = lead?.project_id || route.projectId || null;
  if (!projectId) {
    const { data: projects } = await admin.from('projects').select('id, is_default').eq('owner_id', owner).order('created_at');
    projectId = (projects || []).find((p) => p.is_default)?.id || (projects || [])[0]?.id || null;
  }
  if (!projectId) return ignore('owner has no project');

  const { data: created, error } = await admin.from('messages').insert({
    project_id: projectId, owner_id: owner, lead_id: lead?.id || null,
    direction: 'inbound', status: 'received', subject, body: body.slice(0, 20000),
    from_email: sender, to_email: receivedAt, provider_message_id: emailId,
    ai_meta: { source: 'resend', message_id: rfcId, attachments, headers_from: mail.headers?.from || null, route: route.how, ...(forwarderCheck ? { system: 'forwarder_confirmation' } : {}) },
  }).select('id').single();
  if (error || !created) return NextResponse.json({ error: error?.message || 'insert failed' }, { status: 500 });

  if (forwarderCheck) {
    await admin.from('activity_log').insert({ owner_id: owner, project_id: projectId, kind: 'inbox', message: `Mail forwarder confirmation received ("${subject || ''}") — open it in the Inbox and click the link to activate`, meta: { messageId: created.id, auto: true } });
    return NextResponse.json({ ok: true, messageId: created.id, system: 'forwarder_confirmation' });
  }

  // calendar RSVP ("Accepted: …", "Avböjt: …") → note it on the meeting; not a reply to answer
  const rsvp = rsvpFromSubject(subject);
  const meeting = lead?.data && typeof lead.data === 'object' ? (lead.data as LeadData).meeting : undefined;
  if (rsvp && lead && meeting) {
    const now = new Date().toISOString();
    await admin.from('leads').update({ data: { ...(lead.data as LeadData), meeting: { ...meeting, rsvp, updated_at: now } }, updated_at: now }).eq('id', lead.id);
    await admin.from('messages').update({ handled: true, category: 'meeting_request', ai_meta: { source: 'resend', message_id: rfcId, route: route.how, rsvp, attachments } }).eq('id', created.id);
    await admin.from('activity_log').insert({ owner_id: owner, project_id: projectId, kind: 'meeting', message: `${lead.company_name}: ${RSVP_LABEL[rsvp].toLowerCase()} the meeting invitation`, meta: { leadId: lead.id, rsvp, auto: true } });
    return NextResponse.json({ ok: true, messageId: created.id, leadId: lead.id, rsvp });
  }

  if (lead) {
    await admin.from('leads').update({ next_action_at: null, updated_at: new Date().toISOString() }).eq('id', lead.id);
  }

  // 4. best-effort auto-classification
  let category: string | null = null;
  try {
    const { data: project } = await admin.from('projects').select('*').eq('id', projectId).single();
    const P = project as Project;
    const [ai, knowledge] = await Promise.all([resolveAI(admin, owner, P?.ai_model), knowledgeFor(admin, projectId)]);
    if (ai.apiKey) {
      const { system, user } = classifyPrompt(P, lead, body, knowledge);
      const c = await completeJSON<Classification>({ ...ai, system, messages: [{ role: 'user', content: user }], temperature: 0.3, maxTokens: 900 });
      await admin.from('messages').update({
        category: c.category, needs_human: c.needs_human,
        ai_meta: { source: 'resend', message_id: rfcId, route: route.how, attachments, confidence: c.confidence, summary: c.summary },
      }).eq('id', created.id);
      category = c.category;
      if (lead && ['positive', 'interested', 'meeting_request'].includes(c.category)) {
        await admin.from('leads').update({ stage: c.category === 'meeting_request' ? 'meeting' : 'positive', next_action_at: null }).eq('id', lead.id);
      }
    }
  } catch {
    // leave unclassified; the user can hit "Classify" in the Inbox
  }

  await admin.from('activity_log').insert({
    owner_id: owner, project_id: projectId, kind: 'inbox',
    message: `Reply received from ${lead?.company_name || sender}${category ? ` · ${category}` : ''}`,
    meta: { messageId: created.id, leadId: lead?.id || null, auto: true },
  });

  // 5. the draft takes a few more seconds, so it is written after Resend has its answer
  if (brandProfileOf(ownRow?.data).autoDraft && !isAutomatedMail(subject, sender, mail.headers)) {
    after(async () => {
      try {
        const { data: stored } = await admin.from('messages').select('*').eq('id', created.id).single();
        if (stored) await saveReplyDraft(admin, created.id, await writeReplyDraft(admin, owner, stored as Message));
      } catch {
        // no draft now: the conversation asks for one when it is opened
      }
    });
  }

  return NextResponse.json({ ok: true, messageId: created.id, leadId: lead?.id || null, category });
}

/**
 * A sent email bounced or was marked as spam → stop emailing that lead
 * (Disqualified, or kept for calling when it has a phone). See lib/deliverability.ts.
 */
async function deliveryEvent(event: DeliveryEvent, signed: boolean) {
  const admin = createAdminClient();
  const { data: msg } = await admin.from('messages').select('id, owner_id, lead_id, project_id, to_email, ai_meta')
    .eq('provider_message_id', event.data.email_id).eq('direction', 'outbound').limit(1).maybeSingle();
  if (!msg) return ignore('not an email sent from Klientic');
  const { data: secretRow } = await admin.from('user_secrets').select('api_key').eq('owner_id', msg.owner_id).eq('provider', 'resend').maybeSingle();
  const apiKey = secretRow?.api_key || process.env.RESEND_API_KEY || '';
  const kind = event.type === 'email.complained' ? 'complained' : 'bounced';
  // an unsigned event could be forged — only act when Resend itself confirms it
  if (!signed) {
    const last = apiKey ? await resendLastEvent(apiKey, event.data.email_id) : null;
    if (last !== kind) return ignore('Resend does not confirm this event');
  }
  const b = event.data.bounce || {};
  const action = await applyDeliveryProblem(admin, msg as SentMessage, {
    kind, address: event.data.to?.[0] || msg.to_email, bounceType: b.type || null, reason: b.message || b.subType || null, apiKey,
  });
  return NextResponse.json({ ok: true, messageId: msg.id, kind, action });
}

/** Resend pings the URL when you register it; answer politely. */
export async function GET() {
  return NextResponse.json({ ok: true, endpoint: 'resend inbound webhook' });
}

// ── helpers ─────────────────────────────────────────────────────────────────

function extractAddress(v: string): string {
  const m = v.match(/<([^>]+)>/);
  return (m ? m[1] : v).trim().toLowerCase();
}

/** "Confirm your email forwarder request", "Gmail Forwarding Confirmation", … */
function isForwarderConfirmation(subject: string): boolean {
  return /forward/i.test(subject) && /(confirm|verif|activat|approv|bekräfta|godkänn)/i.test(subject);
}

function isAutomatedSender(sender: string, subject: string): boolean {
  const local = sender.split('@')[0] || '';
  if (/^(no-?reply|noreply-[\w-]*|do-?not-?reply|mailer-daemon|postmaster|bounces?|dmarc[\w-]*|abuse|notifications?)$/i.test(local)) return true;
  if (/-replies@|^noreply-dmarc|dmarc-support|marketing-email/i.test(sender)) return true;
  // system / newsletter subdomains (info.hostinger.com, news.x.com, mail.x.com …) — never a prospect
  if (/@(info|news|newsletter|mail|email|noreply|no-reply|notifications?|alerts?|team)\./i.test(sender)) return true;
  if (/^(team|hello|newsletter|marketing|billing|accounts?)@/i.test(sender) && /hostinger|vercel|resend|supabase|google|github|stripe/i.test(sender)) return true;
  if (/^report domain:/i.test(subject)) return true;
  return false;
}

/** Which user owns one of the recipient addresses, and which of their identities it was. */
function pickOwner(rows: { owner_id: string; from_name: string | null; from_email: string | null; data: Record<string, unknown> | null }[], recipients: string[]): { owner: string; email: string | null } | null {
  // every sending identity a user has (multiple senders live in data.senders)
  const owned = rows.flatMap((r) => sendersFrom(r).map((s) => ({ owner: r.owner_id, email: s.email.trim().toLowerCase() })));
  // prefer an exact identity match anywhere in the recipient chain (forwarded mail lists the
  // forwarding target first, the original address later)
  for (const rcpt of recipients) {
    const hit = owned.find((o) => o.email === rcpt);
    if (hit) return { owner: hit.owner, email: hit.email };
  }
  // otherwise a domain the user sends from (catch-all: alan@famies.app → any famies.app identity)
  for (const rcpt of recipients) {
    const dom = rcpt.split('@')[1];
    const hit = dom && owned.find((o) => o.email.split('@')[1] === dom);
    if (hit) return { owner: hit.owner, email: rcpt };
  }
  return null;
}

/** Standard Svix signature check: HMAC-SHA256(`${id}.${ts}.${body}`) with the base64 secret after "whsec_". */
async function verifySvix(body: string, headers: Headers, secret: string): Promise<boolean> {
  const id = headers.get('svix-id'), ts = headers.get('svix-timestamp'), sigHeader = headers.get('svix-signature');
  if (!id || !ts || !sigHeader) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 5 * 60) return false;
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return sigHeader.split(' ').some((part) => part.split(',')[1] === expected);
}
