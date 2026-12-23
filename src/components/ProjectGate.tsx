'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FolderKanban, Plus, RefreshCw } from 'lucide-react';
import { useApp } from '@/components/providers/AppProvider';
import { Card, EmptyState, Thinking } from '@/components/ui';

/** Pages that work without any project. */
const NO_PROJECT_NEEDED = ['/admin', '/app/settings', '/app/account', '/app/affiliate', '/app/changelog'];

/**
 * Stands in for a page while there is no project to show. Klientic never creates one by
 * itself: a failed load shows "Try again", an empty account asks the person to create one.
 */
export function ProjectGate({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { projects, projectsState, reloadProjects } = useApp();

  if (projects.length || NO_PROJECT_NEEDED.some((p) => path.startsWith(p))) return <>{children}</>;
  if (projectsState === 'loading') return <Thinking label="Loading your projects…" />;
  if (projectsState === 'error') {
    return (
      <Card>
        <EmptyState icon={<RefreshCw size={38} />} title="Your projects did not load" sub="Nothing was changed or created. Check the connection and try again."
          action={<button onClick={reloadProjects} className="btn btn-accent"><RefreshCw size={15} /> Try again</button>} />
      </Card>
    );
  }
  // the Projects page has its own "New project" button
  if (path.startsWith('/app/projects')) return <>{children}</>;
  return (
    <Card>
      <EmptyState icon={<FolderKanban size={38} />} title="No project yet" sub="Create a project when you are ready. If you expected to see yours here, reload the page or sign in again."
        action={<Link href="/app/projects" className="btn btn-accent"><Plus size={15} /> Create a project</Link>} />
    </Card>
  );
}
