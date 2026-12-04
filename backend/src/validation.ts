import { z } from 'zod';

export const Severity = z.enum(['low', 'medium', 'high', 'crash']);
export const Status = z.enum(['open', 'in_progress', 'fixed', 'wontfix']);
export const Source = z.enum(['manual', 'auto']);
export const Engine = z.enum(['unity', 'godot', 'unreal', 'web']);
export const RunContext = z.enum(['editor', 'build']);
export const Platform = z.enum(['windows', 'webgl', 'android', 'linux', 'mac']);
export const CoordSpace = z.enum(['2d', '3d']);

const description = z.string().max(2000);
const buildVersion = z.string().min(1).max(32);

/** POST /bugs body. Strict: unknown keys (including id/createdAt/updatedAt) are rejected. */
export const BugReportCreate = z.strictObject({
  title: z.string().min(1).max(120),
  description: description.optional(),
  severity: Severity,
  status: Status.default('open'),
  source: Source.default('manual'),
  engine: Engine,
  runContext: RunContext,
  buildVersion,
  platform: Platform,
  scene: z.string().max(120).optional(),
  posX: z.number().optional(),
  posY: z.number().optional(),
  posZ: z.number().optional(),
  coordSpace: CoordSpace.optional(),
  envSnapshot: z.record(z.string(), z.unknown()).optional(),
  logKey: z.string().optional(),
  screenshotKey: z.string().optional(),
});
export type BugReportCreate = z.infer<typeof BugReportCreate>;

/** S3 object keys as returned by POST /uploads. */
const screenshotKey = z.string().max(200).startsWith('screenshots/');
const logKey = z.string().max(200).startsWith('logs/');

/**
 * PUT /bugs/{id} body. status, severity, description, and the S3 keys from POST /uploads
 * (screenshotKey, logKey); at least one required.
 */
export const BugReportUpdate = z
  .strictObject({
    status: Status.optional(),
    severity: Severity.optional(),
    description: description.optional(),
    screenshotKey: screenshotKey.optional(),
    logKey: logKey.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'At least one of status, severity, description, screenshotKey, logKey is required',
  });
export type BugReportUpdate = z.infer<typeof BugReportUpdate>;

/**
 * PUT /bugs/{id} body when the caller uses a project key: only the S3 keys from POST /uploads.
 * Status, severity and description stay admin-only.
 */
export const BugAttachmentUpdate = z
  .strictObject({
    screenshotKey: screenshotKey.optional(),
    logKey: logKey.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'At least one of screenshotKey, logKey is required',
  });
export type BugAttachmentUpdate = z.infer<typeof BugAttachmentUpdate>;

/** What POST /uploads can presign a PUT for. */
export const UploadKind = z.enum(['screenshot', 'log']);
export type UploadKind = z.infer<typeof UploadKind>;

/** POST /uploads body. Strict. */
export const UploadRequest = z.strictObject({
  bugId: z.uuid(),
  kind: UploadKind,
});
export type UploadRequest = z.infer<typeof UploadRequest>;

/** POST /downloads body (admin key). Same shape as an upload request. Strict. */
export const DownloadRequest = z.strictObject({
  bugId: z.uuid(),
  kind: UploadKind,
});
export type DownloadRequest = z.infer<typeof DownloadRequest>;

/** GET /projects/{id}/bugs query string filters. */
export const ProjectBugsQuery = z.object({
  status: Status.optional(),
  buildVersion: buildVersion.optional(),
  runContext: RunContext.optional(),
});
export type ProjectBugsQuery = z.infer<typeof ProjectBugsQuery>;

// ---- Projects ------------------------------------------------------------

const projectName = z.string().trim().min(1).max(60);
const projectDescription = z.string().max(500);

/** POST /projects body. Strict: id, keys and counters are set by the server. */
export const ProjectCreate = z.strictObject({
  name: projectName,
  engine: Engine,
  description: projectDescription.optional(),
});
export type ProjectCreate = z.infer<typeof ProjectCreate>;

/** PUT /projects/{id} body. Engine can't change; at least one field required. */
export const ProjectUpdate = z
  .strictObject({
    name: projectName.optional(),
    description: projectDescription.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'At least one of name, description is required',
  });
export type ProjectUpdate = z.infer<typeof ProjectUpdate>;

/** A row in LumaLensProjects. keyHash never leaves the server. */
export interface ProjectRecord {
  id: string;
  name: string;
  engine: z.infer<typeof Engine>;
  description?: string;
  keyHash: string;
  keyHint: string;
  reportCount: number;
  lastReportAt?: string;
  lastBuildVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export type BugReport = BugReportCreate & {
  id: string;
  /** Set by the server from the project key; never accepted from the client. */
  projectId: string;
  createdAt: string;
  updatedAt: string;
};

// ---- Accounts ------------------------------------------------------------

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z.string().min(8).max(128);

/** POST /auth/register body. The invite code is LUMALENS_INVITE_CODE, shared by the team owner. Strict. */
export const RegisterRequest = z.strictObject({
  name: z.string().trim().min(1).max(60),
  email,
  password,
  inviteCode: z.string().min(1).max(200),
});
export type RegisterRequest = z.infer<typeof RegisterRequest>;

/** POST /auth/login body. Strict. */
export const LoginRequest = z.strictObject({
  email,
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequest>;
