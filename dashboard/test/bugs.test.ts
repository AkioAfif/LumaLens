import { describe, expect, it } from 'vitest';
import {
  buildVersions, diffEnv, filterBugs, findCounterpart, showValue, sortBugs, summarize, timeAgo,
} from '../src/lib/bugs';
import type { Bug } from '../src/types';

let n = 0;
function bug(over: Partial<Bug> = {}): Bug {
  n += 1;
  return {
    id: `b${n}`,
    projectId: 'p1',
    title: 'Buildings not see-through',
    severity: 'medium',
    status: 'open',
    source: 'manual',
    engine: 'unity',
    runContext: 'build',
    buildVersion: '0.4.2',
    platform: 'windows',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...over,
  };
}

describe('filterBugs', () => {
  const bugs = [
    bug({ title: 'Roof stays opaque', severity: 'high', scene: 'Town' }),
    bug({ title: 'Crash on load', severity: 'crash', source: 'auto', platform: 'webgl', description: 'NullReference in Loader' }),
    bug({ title: 'Typo in menu', severity: 'low', buildVersion: '0.3.0' }),
  ];

  it('searches title, description, scene and build version, case-insensitive', () => {
    expect(filterBugs(bugs, { search: 'roof' }).map((b) => b.title)).toEqual(['Roof stays opaque']);
    expect(filterBugs(bugs, { search: 'nullreference' }).map((b) => b.title)).toEqual(['Crash on load']);
    expect(filterBugs(bugs, { search: 'town' })).toHaveLength(1);
    expect(filterBugs(bugs, { search: '0.3.0' })).toHaveLength(1);
    expect(filterBugs(bugs, { search: '   ' })).toHaveLength(3);
  });

  it('combines severity, source and platform', () => {
    expect(filterBugs(bugs, { severity: 'crash', source: 'auto', platform: 'webgl' })).toHaveLength(1);
    expect(filterBugs(bugs, { severity: 'crash', platform: 'windows' })).toHaveLength(0);
  });
});

describe('sortBugs', () => {
  const a = bug({ severity: 'low', createdAt: '2026-12-01T09:00:00.000Z' });
  const b = bug({ severity: 'crash', createdAt: '2026-12-01T08:00:00.000Z' });
  const c = bug({ severity: 'crash', createdAt: '2026-12-01T10:00:00.000Z' });

  it('newest, oldest, and severity with newest first on a tie', () => {
    expect(sortBugs([a, b, c], 'newest').map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    expect(sortBugs([a, b, c], 'oldest').map((x) => x.id)).toEqual([b.id, a.id, c.id]);
    expect(sortBugs([a, b, c], 'severity').map((x) => x.id)).toEqual([c.id, b.id, a.id]);
  });

  it('does not change the input', () => {
    const input = [a, b];
    sortBugs(input, 'severity');
    expect(input).toEqual([a, b]);
  });
});

describe('summarize and buildVersions', () => {
  const bugs = [
    bug({ status: 'open', severity: 'crash', runContext: 'build', buildVersion: '0.4.2', createdAt: '2026-12-01T10:00:00.000Z' }),
    bug({ status: 'fixed', severity: 'low', runContext: 'editor', buildVersion: '0.4.1', createdAt: '2026-12-01T09:00:00.000Z' }),
    bug({ status: 'open', severity: 'crash', runContext: 'build', buildVersion: '0.4.2', createdAt: '2026-12-01T08:00:00.000Z' }),
  ];

  it('counts by status, severity and run context', () => {
    const s = summarize(bugs);
    expect(s.total).toBe(3);
    expect(s.byStatus).toMatchObject({ open: 2, fixed: 1, in_progress: 0 });
    expect(s.bySeverity).toMatchObject({ crash: 2, low: 1 });
    expect(s.byRunContext).toEqual({ editor: 1, build: 2 });
  });

  it('lists distinct build versions, newest report first', () => {
    expect(buildVersions(bugs)).toEqual(['0.4.2', '0.4.1']);
  });
});

describe('findCounterpart', () => {
  const buildBug = bug({ runContext: 'build', buildVersion: '0.4.2', createdAt: '2026-12-01T10:00:00.000Z' });

  it('finds the editor report with the same title, preferring the same build version', () => {
    const sameVersion = bug({ runContext: 'editor', buildVersion: '0.4.2', createdAt: '2026-11-20T00:00:00.000Z' });
    const closerButOtherVersion = bug({ runContext: 'editor', buildVersion: '0.4.1', createdAt: '2026-12-01T09:59:00.000Z' });
    expect(findCounterpart(buildBug, [buildBug, closerButOtherVersion, sameVersion])?.id).toBe(sameVersion.id);
  });

  it('picks the closest in time among equal versions, and ignores case and spacing in titles', () => {
    const far = bug({ runContext: 'editor', createdAt: '2026-11-01T00:00:00.000Z' });
    const near = bug({ runContext: 'editor', title: '  buildings NOT   see-through ', createdAt: '2026-12-01T09:00:00.000Z' });
    expect(findCounterpart(buildBug, [far, near])?.id).toBe(near.id);
  });

  it('ignores the same run context, other titles and other projects', () => {
    const candidates = [
      bug({ runContext: 'build' }),
      bug({ runContext: 'editor', title: 'Something else' }),
      bug({ runContext: 'editor', projectId: 'p2' }),
    ];
    expect(findCounterpart(buildBug, candidates)).toBeUndefined();
  });
});

describe('diffEnv', () => {
  it('lists every key, differing rows first, then alphabetical', () => {
    const rows = diffEnv(
      { unity: '6000.6.5f1', graphicsApi: 'Direct3D11', quality: 'High', fps: 60 },
      { unity: '6000.6.5f1', graphicsApi: 'Direct3D12', quality: 'High', locale: 'id-ID' },
    );
    expect(rows.map((r) => [r.key, r.differs])).toEqual([
      ['fps', true],
      ['graphicsApi', true],
      ['locale', true],
      ['quality', false],
      ['unity', false],
    ]);
    expect(rows[0]).toMatchObject({ left: 60, right: undefined });
  });

  it('compares nested values by content', () => {
    const rows = diffEnv({ screen: { w: 1920, h: 1080 } }, { screen: { w: 1920, h: 1080 } });
    expect(rows[0]!.differs).toBe(false);
  });

  it('handles a missing snapshot on either side', () => {
    expect(diffEnv(undefined, { a: 1 })).toEqual([{ key: 'a', left: undefined, right: 1, differs: true }]);
    expect(diffEnv(undefined, undefined)).toEqual([]);
  });
});

describe('showValue and timeAgo', () => {
  it('shows strings plainly, missing as a dash, the rest as JSON', () => {
    expect(showValue('URP')).toBe('URP');
    expect(showValue(undefined)).toBe('—');
    expect(showValue(null)).toBe('—');
    expect(showValue(60)).toBe('60');
    expect(showValue({ w: 1 })).toBe('{"w":1}');
  });

  it('formats relative times and falls back to the date', () => {
    const now = Date.parse('2026-12-01T12:00:00.000Z');
    expect(timeAgo(undefined, now)).toBe('never');
    expect(timeAgo('2026-12-01T11:59:30.000Z', now)).toBe('just now');
    expect(timeAgo('2026-12-01T11:55:00.000Z', now)).toBe('5 min ago');
    expect(timeAgo('2026-12-01T09:00:00.000Z', now)).toBe('3 h ago');
    expect(timeAgo('2026-11-29T12:00:00.000Z', now)).toBe('2 d ago');
    expect(timeAgo('2026-10-01T12:00:00.000Z', now)).toBe('2026-10-01');
    expect(timeAgo('not a date', now)).toBe('not a date');
  });
});
