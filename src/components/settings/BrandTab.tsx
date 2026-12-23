'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Loader2, Sparkles } from 'lucide-react';
import { useApp } from '@/components/providers/AppProvider';
import { Card, Thinking } from '@/components/ui';
import { BRAND_FIELDS, brandProfileOf, type BrandProfile } from '@/lib/brandProfile';
import { patchSettingsData } from '@/lib/settingsData';

/** Settings → Brand Profile: what the agent may say about the company when it drafts an answer. */
export function BrandTab() {
  const { user, supabase, refreshSettings } = useApp();
  const [f, setF] = useState<BrandProfile | null>(null);
  const [answers, setAnswers] = useState<number | null>(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);

  // read the stored profile now: the settings loaded with the page may be older
  useEffect(() => {
    supabase.from('user_settings').select('data').eq('owner_id', user.id).maybeSingle().then(({ data, error }) => {
      if (error) setFailed(error.message);
      else setF(brandProfileOf(data?.data));
    });
    supabase.from('messages').select('id', { count: 'exact', head: true })
      .eq('direction', 'outbound').eq('status', 'sent').eq('ai_meta->>mode', 'reply')
      .then(({ count }) => setAnswers(count ?? null));
  }, [supabase, user.id]);

  if (failed) return <Card><p className="text-[13px]" style={{ color: 'var(--red)' }}>The Brand Profile did not load: {failed}. Reload the page.</p></Card>;
  if (!f) return <Thinking label="Loading the Brand Profile…" />;

  const set = <K extends keyof BrandProfile>(k: K, v: BrandProfile[K]) => setF((p) => ({ ...p!, [k]: v }));

  async function save() {
    setBusy(true);
    try {
      await patchSettingsData(supabase, user.id, { brand_profile: f });
      await refreshSettings();
      toast.success('Brand Profile saved');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save'); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <Card>
        <div className="card-h"><h3>How drafts work</h3></div>
        <div className="space-y-2 text-[13px] text-dim">
          <p><Sparkles size={13} className="mr-1 inline text-accent" />When someone replies, the agent writes a draft from this profile and from the way you have answered before. <b className="text-ink">A draft is never sent by itself.</b> You read it in the conversation, change what you like and press Send reply.</p>
          {answers !== null && <p>It is learning from <b className="text-ink">{answers}</b> {answers === 1 ? 'answer' : 'answers'} sent from Klientic. Every answer you send is used in the next drafts.</p>}
        </div>
        <label className="mt-3 flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink">
          <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={f.autoDraft} onChange={(e) => set('autoDraft', e.target.checked)} />
          Write a draft automatically when a reply arrives
        </label>
      </Card>

      <Card>
        <div className="card-h"><h3>Brand Profile</h3><span className="text-[12px] text-dim">One profile for the whole account · any language</span></div>
        {BRAND_FIELDS.map((b) => (
          <div className="field" key={b.key}>
            <label htmlFor={`brand-${b.key}`}>{b.label}</label>
            {b.rows === 1
              ? <input id={`brand-${b.key}`} className="input" value={f[b.key]} onChange={(e) => set(b.key, e.target.value)} placeholder={b.placeholder} />
              : <textarea id={`brand-${b.key}`} className="input" rows={b.rows} value={f[b.key]} onChange={(e) => set(b.key, e.target.value)} placeholder={b.placeholder} />}
            {b.hint && <p className="hint">{b.hint}</p>}
          </div>
        ))}
        <button onClick={save} disabled={busy} className="btn btn-accent">{busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Save profile</button>
      </Card>
    </div>
  );
}
