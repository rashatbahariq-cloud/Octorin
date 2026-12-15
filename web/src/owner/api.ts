import { createClient } from '../shared/client';
export const api = createClient({ storageKey: 'octorin.owner.session', refreshPath: '/v1/auth/refresh' });
