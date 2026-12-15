import { createClient } from '../shared/client';
export const api = createClient({ storageKey: 'octorin.portal.session', refreshPath: '/platform/auth/refresh' });
