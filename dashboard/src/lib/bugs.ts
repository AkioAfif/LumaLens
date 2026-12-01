// Pure helpers for bug lists: client-side filtering, sorting, summaries, and the
// editor vs build comparison. No React here, so it's unit-tested directly.
import type { Bug, RunContext, Severity, Status } from '../types';

export interface ClientFilters {
  search?: string;
  severity?: Severity;
  source?: Bug['source'];
  platform?: Bug['platform'];
}

const SEVERITY_RANK: Record<Severity, number> = { crash: 0, high: 1, medium: 2, low: 3 };

/** Search matches the title, description, scene and build version, case-insensitive. */
export function filterBugs(bugs: Bug[], f: ClientFilters): Bug[] {
  const needle = f.search?.trim().toLowerCase();
  return bugs.filter((b) => {
    if (f.severity && b.severity !== f.severity) return false;
    if (f.source && b.source !== f.source) return false;
    if (f.platform && b.platform !== f.platform) return false;
    if (needle) {
      const hay = [b.title, b.description, b.scene, b.buildVersion].filter(Boolean).join('\n').toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export type SortKey = 'newest' | 'oldest' | 'severity';

export function sortBugs(bugs: Bug[], key: SortKey): Bug[] {
  const copy = [...bugs];
  if (key === 'severity') {
    copy.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.createdAt.localeCompare(a.createdAt));
  } else {
    copy.sort((a, b) => (key === 'newest' ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt)));
  }
  return copy;
}

export interface Summary {
  total: number;
  byStatus: Record<Status, number>;
  bySeverity: Record<Severity, number>;
  byRunContext: Record<RunContext, number>;
}

export function summarize(bugs: Bug[]): Summary {
  const s: Summary = {
    total: bugs.length,
    byStatus: { open: 0, in_progress: 0, fixed: 0, wontfix: 0 },
    bySeverity: { crash: 0, high: 0, medium: 0, low: 0 },
    byRunContext: { editor: 0, build: 0 },
  };
  for (const b of bugs) {
    s.byStatus[b.status] += 1;
    s.bySeverity[b.severity] += 1;
    s.byRunContext[b.runContext] += 1;
  }
  return s;
}

/** Distinct build versions, newest report first. */
export function buildVersions(bugs: Bug[]): string[] {
  const seen = new Set<string>();
  for (const b of sortBugs(bugs, 'newest')) seen.add(b.buildVersion);
  return [...seen];
}

/**
 * The report from the other run context that most likely shows the same bug: same project and
 * title, other runContext, preferring the same build version, then the closest in time.
 */
export function findCounterpart(bug: Bug, candidates: Bug[]): Bug | undefined {
  const other: RunContext = bug.runContext === 'editor' ? 'build' : 'editor';
  const title = normalizeTitle(bug.title);
  const matches = candidates.filter((c) =>
    c.id !== bug.id && c.projectId === bug.projectId && c.runContext === other && normalizeTitle(c.title) === title);
  const t = Date.parse(bug.createdAt);
  matches.sort((a, b) =>
    Number(b.buildVersion === bug.buildVersion) - Number(a.buildVersion === bug.buildVersion)
    || Math.abs(Date.parse(a.createdAt) - t) - Math.abs(Date.parse(b.createdAt) - t));
  return matches[0];
}

function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface EnvRow {
  key: string;
  left: unknown;
  right: unknown;
  differs: boolean;
}

/** Every envSnapshot key of both sides, differing rows first, then alphabetical. */
export function diffEnv(left?: Record<string, unknown>, right?: Record<string, unknown>): EnvRow[] {
  const keys = new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})]);
  const rows = [...keys].map((key) => {
    const l = left?.[key];
    const r = right?.[key];
    return { key, left: l, right: r, differs: JSON.stringify(l) !== JSON.stringify(r) };
  });
  rows.sort((a, b) => Number(b.differs) - Number(a.differs) || a.key.localeCompare(b.key));
  return rows;
}

/** How a snapshot value is shown: strings as-is, missing as an em dash, the rest as JSON. */
export function showValue(v: unknown): string {
  if (v === undefined || v === null) return '—';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

/** "5 min ago" style, from an ISO time; falls back to the date for anything older than a week. */
export function timeAgo(iso: string | undefined, now: number = Date.now()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(t).toISOString().slice(0, 10);
}
