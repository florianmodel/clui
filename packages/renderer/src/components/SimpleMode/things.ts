import type { ProjectMeta, UISchema } from '@gui-bridge/shared';
import { conversionPair, friendlyProjectName, sampleFailure, type Workflow } from '@gui-bridge/shared';
import type { Creation } from '@gui-bridge/shared';
import { iconForText } from '../ui/Icon.js';
import type { IconName } from '../ui/Icon.js';
import { getLanguage, t } from '../../i18n/index.js';

/**
 * Everything the person has in CLUI, shown as one "Your things" list:
 * jobs (one per workflow of an installed tool), local web apps, pages the
 * assistant made, and tools that need attention before they can run.
 */
export interface Thing {
  key: string;
  kind: 'job' | 'page' | 'app' | 'attention';
  title: string;
  subtitle?: string;
  icon: IconName;
  projectId?: string;
  workflowId?: string;
  creationId?: string;
  createdAt?: string;
}

export function friendlyName(repo: string): string {
  return friendlyProjectName(repo);
}

/** Preserve proper names and capitalization in the language supplied by the tool. */
export function jobTitle(name: string): string {
  const clean = name.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.charAt(0).toLocaleUpperCase(getLanguage()) + clean.slice(1);
}

export function taskTitle(workflow: Workflow): string {
  const pair = conversionPair(workflow);
  return pair ? t('jobs.task.convert', { from: pair.input.toUpperCase(), to: pair.output.toUpperCase() })
    : jobTitle(workflow.name);
}

/** Older installs don't record how they run; a Docker image means Docker. */
export function needsDocker(p: ProjectMeta): boolean {
  return p.executionMode === 'docker' || (!p.executionMode && !!p.dockerImage && !p.nativeBinary);
}

/** The job's own name decides the icon; the description is only a fallback. */
function iconFor(primary: string, fallback: string): IconName {
  const icon = iconForText(primary);
  return icon !== 'tool' ? icon : iconForText(fallback);
}

export function thingsFromProjects(
  projects: ProjectMeta[],
  schemas: Map<string, UISchema>,
  dockerRunning: boolean,
): Thing[] {
  const things: Thing[] = [];
  for (const p of projects) {
    const name = friendlyName(p.repo);
    if (p.projectType === 'web-app' && p.status === 'ready') {
      things.push({ key: `app:${p.projectId}`, kind: 'app', title: name, subtitle: t('shell.thing.opensInside'), icon: 'globe', projectId: p.projectId });
      continue;
    }
    if (p.status === 'unsupported' || p.status === 'error') {
      things.push({ key: `attn:${p.projectId}`, kind: 'attention', title: name, subtitle: t('shell.thing.cantRun'), icon: 'alert', projectId: p.projectId });
      continue;
    }
    if (p.status === 'no-schema') {
      things.push({ key: `attn:${p.projectId}`, kind: 'attention', title: name, subtitle: t('shell.thing.finishSetup'), icon: 'alert', projectId: p.projectId });
      continue;
    }
    if (p.status !== 'ready') continue;
    if (needsDocker(p) && !dockerRunning) {
      things.push({ key: `attn:${p.projectId}`, kind: 'attention', title: name, subtitle: t('shell.thing.needsDocker'), icon: 'alert', projectId: p.projectId });
      continue;
    }
    const schema = schemas.get(p.projectId);
    const workflows = schema?.workflows ?? [];
    if (workflows.length === 0) {
      things.push({ key: `job:${p.projectId}`, kind: 'job', title: name, icon: iconForText(`${p.repo} ${p.description}`), projectId: p.projectId });
      continue;
    }
    for (const wf of workflows) {
      const title = taskTitle(wf);
      things.push({
        key: `job:${p.projectId}:${wf.id}`,
        kind: sampleFailure(p.verification, wf.id) ? 'attention' : 'job',
        title,
        icon: iconFor(wf.name, `${wf.description} ${p.repo}`),
        projectId: p.projectId,
        workflowId: wf.id,
      });
    }
  }
  return things;
}

export function thingsFromCreations(creations: Creation[]): Thing[] {
  return creations.map((c) => ({
    key: `page:${c.id}`,
    kind: 'page' as const,
    title: c.title,
    subtitle: t('shell.thing.page'),
    icon: 'sparkle' as const,
    creationId: c.id,
    createdAt: c.createdAt,
  }));
}

/** "today", "yesterday", "3 days ago", or a short date, in the app's language. Empty when the date is unknown. */
export function relativeDate(iso?: string, now: Date = new Date()): string {
  if (!iso) return '';
  const then = new Date(iso);
  if (Number.isNaN(then.getTime()) || then.getTime() <= 86_400_000) return '';
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(then)) / 86_400_000);
  const language = getLanguage();
  if (days < 7) return new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-Math.max(0, days), 'day');
  const date = then.toLocaleDateString(language, { day: 'numeric', month: 'long', year: then.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return t('shell.date.on', { date });
}
