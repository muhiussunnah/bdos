'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { ModelInfo } from '@/lib/ai/models';
import type { ProviderKey } from '@/lib/constants';

const cache = new Map<string, ModelInfo[]>();
const cacheKey = (provider: string, typed: string) => `${provider}:${typed || 'saved'}`;

/** After a key is saved or removed, ask the provider again. */
export function forgetModels(provider: string) {
  for (const k of Array.from(cache.keys())) if (k.startsWith(`${provider}:`)) cache.delete(k);
}

/**
 * The provider's live model list. `typed` = a key that is not saved yet ('' = use the saved one).
 * `version` changes when the saved key changes.
 */
export function useModels(provider: ProviderKey, typed: string, version = '') {
  const [state, setState] = useState<{ models: ModelInfo[]; loading: boolean; error: string }>({ models: [], loading: true, error: '' });

  useEffect(() => {
    let live = true;
    const id = cacheKey(provider, typed);
    const cached = cache.get(id);
    if (cached) { setState({ models: cached, loading: false, error: '' }); return; }
    setState({ models: [], loading: true, error: '' });
    // wait until typing or pasting has settled
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/ai/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider, apiKey: typed || undefined }) });
        const d = await res.json().catch(() => ({})) as { models?: ModelInfo[]; error?: string };
        if (!res.ok) throw new Error(d.error || 'Could not load the models');
        const models = d.models || [];
        if (models.length) cache.set(id, models);
        if (live) setState({ models, loading: false, error: '' });
      } catch (e) {
        if (live) setState({ models: [], loading: false, error: e instanceof Error ? e.message : 'Could not load the models' });
      }
    }, typed ? 700 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [provider, typed, version]);

  return state;
}

/** A model dropdown you can search; any other model id can be typed in as well. */
export function ModelPicker({ value, onChange, models, loading, noneLabel, label }: {
  value: string; onChange: (id: string) => void; models: ModelInfo[]; loading?: boolean;
  /** adds a first choice with value '' (e.g. "Use workspace default") */
  noneLabel?: string; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = models.filter((m) => words.every((w) => `${m.id} ${m.name}`.toLowerCase().includes(w)));
  const custom = q.trim() && !/\s/.test(q.trim()) && !models.some((m) => m.id === q.trim()) ? q.trim() : '';
  const pick = (id: string) => { onChange(id); setOpen(false); setQ(''); };
  const row = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-surface-2';

  return (
    <div className="relative" ref={box} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      <button type="button" className="input flex items-center gap-2 text-left" aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => setOpen((v) => !v)}>
        <span className="min-w-0 flex-1 truncate">{value || noneLabel || 'Choose a model'}</span>
        <ChevronDown size={14} className="flex-none text-faint" />
      </button>
      {open && (
        <div className="absolute right-0 top-[calc(100%+4px)] z-50 w-full min-w-[300px] rounded-xl border border-line bg-surface p-1.5 shadow-pop">
          <input autoFocus className="input !py-2 !text-[13px]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models…"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (found[0]) pick(found[0].id); else if (custom) pick(custom); } }} />
          <div className="px-2.5 py-1 text-[11px] text-faint">{loading ? 'Loading the list from the provider…' : `${found.length} of ${models.length} models`}</div>
          <div className="max-h-72 overflow-y-auto" role="listbox">
            {noneLabel && !q && <button type="button" className={row} onClick={() => pick('')}><span className="flex-1">{noneLabel}</span>{!value && <Check size={13} className="text-accent" />}</button>}
            {found.map((m) => (
              <button type="button" key={m.id} role="option" aria-selected={m.id === value} className={row} onClick={() => pick(m.id)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">{m.name}</span>
                  {m.name !== m.id && <span className="block truncate text-[11px] text-faint">{m.id}</span>}
                </span>
                {m.id === value && <Check size={13} className="flex-none text-accent" />}
              </button>
            ))}
            {custom && <button type="button" className={row} onClick={() => pick(custom)}>Use “{custom}” as typed</button>}
          </div>
        </div>
      )}
    </div>
  );
}
