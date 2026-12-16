import { route } from '@/server/http';
export const GET = route(null, async ({ actor }) => ({ id: actor.userId, name: actor.name, locale: actor.locale, perms: [...actor.perms], allScopes: actor.allScopes }));
