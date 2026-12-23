/**
 * Brand Profile (Settings → Brand Profile): what the company says about itself.
 * Stored for the whole account in user_settings.data.brand_profile and read by the
 * agent when it drafts an answer (lib/ai/replyDraft.ts).
 */
export interface BrandProfile {
  companyName: string;
  website: string;
  about: string;
  mission: string;
  vision: string;
  objectives: string;
  offer: string;
  moreInfo: string;
  faq: string;
  signature: string;
  rules: string;
  /** write a draft by itself when a reply arrives (a draft is never sent by itself) */
  autoDraft: boolean;
}

export type BrandTextKey = Exclude<keyof BrandProfile, 'autoDraft'>;

export const BRAND_FIELDS: { key: BrandTextKey; label: string; placeholder: string; rows: number; hint?: string }[] = [
  { key: 'companyName', label: 'Company name', placeholder: 'Famies', rows: 1 },
  { key: 'website', label: 'Website', placeholder: 'https://famies.se', rows: 1 },
  { key: 'about', label: 'About the company', placeholder: 'Who you are, where you work, who you help.', rows: 4 },
  { key: 'mission', label: 'Mission', placeholder: 'Why the company exists.', rows: 3 },
  { key: 'vision', label: 'Vision', placeholder: 'Where you want to be in a few years.', rows: 3 },
  { key: 'objectives', label: 'Goals and objectives', placeholder: 'What you are working towards now.', rows: 3 },
  { key: 'offer', label: 'What you offer', placeholder: 'Products and services, what a partner gets, what it costs or does not cost.', rows: 4 },
  { key: 'moreInfo', label: '“Tell me more about your company”', placeholder: 'The answer you usually give when someone wants to know more.', rows: 6, hint: 'The agent builds on this text when a reply asks for more information.' },
  { key: 'faq', label: 'Common questions and your answers', placeholder: 'Question: What does it cost?\nAnswer: …', rows: 6 },
  { key: 'signature', label: 'Sign-off', placeholder: 'Best regards,\nName\nFamies', rows: 3 },
  { key: 'rules', label: 'How to write (do and don’t)', placeholder: 'Short and warm. Never promise a price or a date. Offer a 15 minute call.', rows: 3 },
];

export function brandProfileOf(data: unknown): BrandProfile {
  const raw = ((data as { brand_profile?: Partial<BrandProfile> } | null | undefined)?.brand_profile || {}) as Partial<BrandProfile>;
  const text = (k: BrandTextKey) => (typeof raw[k] === 'string' ? (raw[k] as string) : '');
  return {
    ...(Object.fromEntries(BRAND_FIELDS.map((f) => [f.key, text(f.key)])) as Record<BrandTextKey, string>),
    autoDraft: raw.autoDraft !== false,
  };
}

/** The filled-in fields as a prompt block ('' when nothing is filled in). */
export function brandContext(b: BrandProfile): string {
  return BRAND_FIELDS
    .filter((f) => f.key !== 'signature' && f.key !== 'rules' && b[f.key].trim())
    .map((f) => `${f.label}: ${b[f.key].trim().slice(0, 2500)}`)
    .join('\n')
    .slice(0, 9000);
}
