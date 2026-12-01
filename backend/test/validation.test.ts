import { describe, expect, it } from 'vitest';
import {
  BugAttachmentUpdate,
  BugReportCreate,
  ProjectBugsQuery,
  ProjectCreate,
  ProjectUpdate,
} from '../src/validation.js';

const ID = '11111111-2222-4333-8444-555555555555';

describe('BugReportCreate', () => {
  it('rejects a client-sent projectId', () => {
    const res = BugReportCreate.safeParse({
      title: 't',
      severity: 'low',
      engine: 'unity',
      runContext: 'build',
      buildVersion: '1.0',
      platform: 'windows',
      projectId: ID,
    });
    expect(res.success).toBe(false);
    expect(res.error?.issues[0]?.code).toBe('unrecognized_keys');
  });
});

describe('ProjectCreate', () => {
  it('accepts name and engine, description optional', () => {
    expect(ProjectCreate.parse({ name: 'Moon Rover', engine: 'unity' })).toEqual({
      name: 'Moon Rover',
      engine: 'unity',
    });
  });

  it('trims the name', () => {
    expect(ProjectCreate.parse({ name: '  Moon  ', engine: 'godot' }).name).toBe('Moon');
  });

  it.each([
    ['missing engine', { name: 'x' }],
    ['bad engine', { name: 'x', engine: 'cryengine' }],
    ['empty name', { name: '', engine: 'unity' }],
    ['blank name', { name: '   ', engine: 'unity' }],
    ['name over 60 chars', { name: 'x'.repeat(61), engine: 'unity' }],
    ['description over 500 chars', { name: 'x', engine: 'unity', description: 'd'.repeat(501) }],
    ['client-sent id', { name: 'x', engine: 'unity', id: ID }],
    ['client-sent keyHash', { name: 'x', engine: 'unity', keyHash: 'abc' }],
    ['client-sent reportCount', { name: 'x', engine: 'unity', reportCount: 5 }],
  ])('rejects %s', (_label, body) => {
    expect(ProjectCreate.safeParse(body).success).toBe(false);
  });
});

describe('ProjectUpdate', () => {
  it('accepts name or description', () => {
    expect(ProjectUpdate.parse({ name: 'New' })).toEqual({ name: 'New' });
    expect(ProjectUpdate.parse({ description: '' })).toEqual({ description: '' });
  });

  it.each([
    ['empty body', {}],
    ['engine change', { engine: 'godot' }],
    ['blank name', { name: ' ' }],
  ])('rejects %s', (_label, body) => {
    expect(ProjectUpdate.safeParse(body).success).toBe(false);
  });
});

describe('BugAttachmentUpdate', () => {
  it('accepts screenshotKey and logKey', () => {
    const body = { screenshotKey: `screenshots/${ID}.png`, logKey: `logs/${ID}.txt` };
    expect(BugAttachmentUpdate.parse(body)).toEqual(body);
  });

  it.each([
    ['empty body', {}],
    ['status', { status: 'fixed' }],
    ['severity next to a key', { severity: 'crash', logKey: `logs/${ID}.txt` }],
    ['description', { description: 'hi' }],
    ['logKey outside logs/', { logKey: 'screenshots/x.png' }],
  ])('rejects %s', (_label, body) => {
    expect(BugAttachmentUpdate.safeParse(body).success).toBe(false);
  });
});

describe('ProjectBugsQuery', () => {
  it('accepts status, buildVersion and runContext', () => {
    const q = { status: 'open', buildVersion: '0.3.1', runContext: 'editor' };
    expect(ProjectBugsQuery.parse(q)).toEqual(q);
  });

  it('rejects a bad runContext', () => {
    expect(ProjectBugsQuery.safeParse({ runContext: 'server' }).success).toBe(false);
  });
});
