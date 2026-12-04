// The API URL can be fixed for this machine in dashboard/.env.local (git-ignored):
//   VITE_LUMALENS_API_URL=https://<url-id>.lambda-url.us-east-1.on.aws
// Then the sign-in pages don't ask for it. It's an address, not a secret: no key goes in .env.
import { normalizeApiUrl } from './lib/session';

export const configuredApiUrl: string | null = normalizeApiUrl(import.meta.env.VITE_LUMALENS_API_URL ?? '');
