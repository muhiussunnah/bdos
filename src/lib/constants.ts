export const BRAND = {
  name: 'Klientic',
  full: 'Client Acquisition OS',
  domain: 'klientic.com',
  email: 'support@klientic.com',
  tagline: 'Find, win and keep clients — on autopilot.',
};

export type NavItem = { href: string; label: string; icon: string; group: string; badgeKey?: string };

export const NAV: NavItem[] = [
  { href: '/app/dashboard', label: 'Dashboard', icon: 'LayoutDashboard', group: 'agent' },
  { href: '/app/autopilot', label: 'Autopilot', icon: 'Sparkles', group: 'agent' },
  { href: '/app/leads', label: 'Leads', icon: 'Users', group: 'pipeline' },
  { href: '/app/companies', label: 'Companies', icon: 'Building2', group: 'pipeline' },
  { href: '/app/outreach', label: 'Outreach', icon: 'Send', group: 'pipeline' },
  { href: '/app/inbox', label: 'Inbox', icon: 'Inbox', group: 'pipeline', badgeKey: 'inbox' },
  { href: '/app/followups', label: 'Follow-ups', icon: 'Repeat', group: 'pipeline', badgeKey: 'followups' },
  { href: '/app/meetings', label: 'Meetings', icon: 'CalendarDays', group: 'pipeline' },
  { href: '/app/tasks', label: 'Tasks', icon: 'ListChecks', group: 'pipeline', badgeKey: 'tasks' },
  { href: '/app/reports', label: 'Reports', icon: 'BarChart3', group: 'system' },
  { href: '/app/knowledge', label: 'Knowledge Base', icon: 'BookOpen', group: 'system' },
  { href: '/app/changelog', label: 'What’s new', icon: 'History', group: 'system' },
  { href: '/app/projects', label: 'Projects', icon: 'FolderKanban', group: 'system' },
  { href: '/app/settings', label: 'Settings', icon: 'Settings', group: 'system' },
  { href: '/app/account', label: 'My Account', icon: 'UserCircle', group: 'account' },
  { href: '/app/affiliate', label: 'Affiliate', icon: 'Share2', group: 'account' },
];

export const NAV_GROUPS: Record<string, string> = {
  agent: 'Agent',
  pipeline: 'Pipeline',
  system: 'System',
  account: 'Account',
};

export type ProviderKey = 'openai' | 'anthropic' | 'google' | 'openrouter';

export const PROVIDERS: {
  key: ProviderKey;
  label: string;
  keyUrl: string;
  models: string[];
  placeholder: string;
}[] = [
  {
    key: 'openai',
    label: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
    placeholder: 'sk-...',
  },
  {
    key: 'anthropic',
    label: 'Anthropic',
    keyUrl: 'https://platform.claude.com/settings/keys',
    models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'],
    placeholder: 'sk-ant-...',
  },
  {
    key: 'google',
    label: 'Google Gemini',
    keyUrl: 'https://aistudio.google.com/app/apikey',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    placeholder: 'AIza...',
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    keyUrl: 'https://openrouter.ai/keys',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-5.6', 'anthropic/claude-opus-5.6'],
    placeholder: 'sk-or-...',
  },
];

export const REPLY_CATEGORIES: { key: string; label: string; tone: string }[] = [
  { key: 'positive', label: 'Positive', tone: 'ok' },
  { key: 'interested', label: 'Interested', tone: 'ok' },
  { key: 'wants_info', label: 'Wants Info', tone: 'info' },
  { key: 'meeting_request', label: 'Meeting Request', tone: 'ok' },
  { key: 'referral', label: 'Referral', tone: 'info' },
  { key: 'partnership', label: 'Partnership', tone: 'ok' },
  { key: 'pricing', label: 'Pricing Question', tone: 'warn' },
  { key: 'objection', label: 'Objection', tone: 'warn' },
  { key: 'not_interested', label: 'Not Interested', tone: 'bad' },
  { key: 'unsubscribe', label: 'Unsubscribe', tone: 'bad' },
  { key: 'human_review', label: 'Human Review', tone: 'warn' },
];

export const LANGS: [string, string][] = [
  ['en', 'English'],
  ['sv', 'Svenska'],
  ['de', 'Deutsch'],
  ['fr', 'Français'],
  ['es', 'Español'],
];
