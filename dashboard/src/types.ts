// Shapes returned by the LumaLens API (docs/openapi.yaml, backend/src/validation.ts).

export type Severity = 'low' | 'medium' | 'high' | 'crash';
export type Status = 'open' | 'in_progress' | 'fixed' | 'wontfix';
export type Source = 'manual' | 'auto';
export type Engine = 'unity' | 'godot' | 'unreal' | 'web';
export type RunContext = 'editor' | 'build';
export type Platform = 'windows' | 'webgl' | 'android' | 'linux' | 'mac';
export type FileKind = 'screenshot' | 'log';

export const SEVERITIES: Severity[] = ['crash', 'high', 'medium', 'low'];
export const STATUSES: Status[] = ['open', 'in_progress', 'fixed', 'wontfix'];
export const ENGINES: Engine[] = ['unity', 'godot', 'unreal', 'web'];

export interface Project {
  id: string;
  name: string;
  engine: Engine;
  description?: string;
  keyHint: string;
  reportCount: number;
  lastReportAt?: string;
  lastBuildVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Bug {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  severity: Severity;
  status: Status;
  source: Source;
  engine: Engine;
  runContext: RunContext;
  buildVersion: string;
  platform: Platform;
  scene?: string;
  posX?: number;
  posY?: number;
  posZ?: number;
  coordSpace?: '2d' | '3d';
  envSnapshot?: Record<string, unknown>;
  screenshotKey?: string;
  logKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface List<T> {
  items: T[];
  count: number;
}

export interface BugFilters {
  status?: Status;
  buildVersion?: string;
  runContext?: RunContext;
}

export interface BugChanges {
  status?: Status;
  severity?: Severity;
  description?: string;
}

export interface DownloadTicket {
  downloadUrl: string;
  key: string;
  contentType: string;
  expiresIn: number;
}

export interface User {
  id: string;
  email: string;
  name: string;
  createdAt?: string;
}

/** What POST /auth/login and /auth/register return. */
export interface SessionResponse {
  user: User;
  token: string;
  expiresAt: string;
}
