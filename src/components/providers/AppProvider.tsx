'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { promoteScheduled } from '@/lib/scheduled';
import type { Profile, Project, UserSettings } from '@/lib/types';

interface AppState {
  user: User;
  profile: Profile | null;
  isAdmin: boolean;
  projects: Project[];
  /** whether the project list is known: 'error' = it could not be loaded (never treat that as "no projects") */
  projectsState: 'ready' | 'loading' | 'error';
  reloadProjects: () => void;
  project: Project | null;
  settings: UserSettings | null;
  counts: { inbox: number; tasks: number; followups: number };
  setProjectId: (id: string) => void;
  refreshProjects: () => Promise<Project[]>;
  refreshCounts: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  supabase: ReturnType<typeof createClient>;
}

const Ctx = createContext<AppState | null>(null);
export const useApp = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp must be used inside AppProvider');
  return v;
};

const LS_KEY = 'klientic.activeProject';

export function AppProvider({
  user,
  profile,
  isAdmin,
  initialProjects,
  initialSettings,
  children,
}: {
  user: User;
  profile: Profile | null;
  isAdmin: boolean;
  initialProjects: Project[];
  initialSettings: UserSettings | null;
  children: React.ReactNode;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [projects, setProjects] = useState<Project[]>(initialProjects);
  const projectsRef = useRef(initialProjects);
  useEffect(() => { projectsRef.current = projects; }, [projects]);
  const [projectsState, setProjectsState] = useState<AppState['projectsState']>(initialProjects.length ? 'ready' : 'loading');
  const [settings, setSettings] = useState<UserSettings | null>(initialSettings);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [counts, setCounts] = useState({ inbox: 0, tasks: 0, followups: 0 });

  /** null = the list could not be read; the one we already have stays. */
  const loadProjects = useCallback(async () => {
    const { data, error } = await supabase.from('projects').select('*').order('created_at');
    if (error || !data) return null;
    setProjects(data as Project[]);
    return data as Project[];
  }, [supabase]);

  const reloadProjects = useCallback(() => {
    setProjectsState('loading');
    loadProjects().then((list) => setProjectsState(list ? 'ready' : 'error'), () => setProjectsState('error'));
  }, [loadProjects]);

  // The server sent no projects: either there are none, or its read failed. Ask again from here.
  // Projects are only ever created by a person, on the Projects page.
  useEffect(() => {
    if (!initialProjects.length) reloadProjects();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // pick the active project once projects are known
  useEffect(() => {
    if (!projects.length) { setActiveId(null); return; }
    const stored = typeof window !== 'undefined' ? localStorage.getItem(LS_KEY) : null;
    const chosen = projects.find((p) => p.id === stored) || projects.find((p) => p.is_default) || projects[0];
    setActiveId(chosen?.id ?? null);
  }, [projects]);

  const project = useMemo(() => projects.find((p) => p.id === activeId) || null, [projects, activeId]);

  const setProjectId = useCallback((id: string) => {
    setActiveId(id);
    if (typeof window !== 'undefined') localStorage.setItem(LS_KEY, id);
  }, []);

  const refreshProjects = useCallback(async () => (await loadProjects()) ?? projectsRef.current, [loadProjects]);

  const refreshSettings = useCallback(async () => {
    const { data } = await supabase.from('user_settings').select('*').eq('owner_id', user.id).maybeSingle();
    setSettings((data as UserSettings) || null);
  }, [supabase, user.id]);

  const refreshCounts = useCallback(async () => {
    if (!activeId) return;
    await promoteScheduled(supabase, user.id).catch(() => 0); // drip-fed emails whose time has come
    const nowIso = new Date().toISOString();
    const [{ count: inbox }, { count: tasks }, { count: followups }] = await Promise.all([
      supabase.from('messages').select('id', { count: 'exact', head: true })
        .eq('project_id', activeId).eq('direction', 'inbound').eq('handled', false),
      supabase.from('tasks').select('id', { count: 'exact', head: true })
        .eq('project_id', activeId).eq('status', 'open'),
      supabase.from('leads').select('id', { count: 'exact', head: true })
        .eq('project_id', activeId).in('stage', ['contacted', 'followup1', 'followup2', 'followup3'])
        .not('next_action_at', 'is', null).lte('next_action_at', nowIso),
    ]);
    setCounts({ inbox: inbox || 0, tasks: tasks || 0, followups: followups || 0 });
  }, [supabase, activeId]);

  useEffect(() => {
    if (activeId) refreshCounts();
  }, [activeId, refreshCounts]);

  // theme
  useEffect(() => {
    const theme = settings?.theme || 'light';
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [settings?.theme]);

  const value: AppState = {
    user, profile, isAdmin, projects, projectsState, reloadProjects, project, settings, counts,
    setProjectId, refreshProjects, refreshCounts, refreshSettings, supabase,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
