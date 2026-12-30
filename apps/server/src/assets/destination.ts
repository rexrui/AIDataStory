import { uuid } from './model.js';

// Server-side policy only. All capabilities come from scoped reads of the
// SAME asset for this request. No URL or list result grants access.
type Access = {
  published?: string;
  working?: string; // active owner only
  team?: string; // immutable grant revision
  history?: string; // explicitly authorized past revision
  recovery?: string; // checked document draft
  deletedReview?: string; // checked administrator review
};
type Intent = 'detail' | 'edit' | 'preview' | 'history' | 'recovery' | 'deletedReview';
export function assetDestination(intent: Intent, access: Access) {
  const { working, published, team } = access;
  if (intent === 'detail') {
    if (published)
      return {
        scope: 'published',
        revision: published,
        editable: !!working,
        modified: !!working && working !== published,
      };
    if (working) return { scope: 'working', revision: working, editable: true };
    if (team) return { scope: 'team', revision: team, editable: false };
    return;
  }
  if (intent === 'deletedReview')
    return access.deletedReview ? { scope: intent, revision: access.deletedReview, editable: false } : undefined;
  if (!working) return;
  if (intent === 'edit' || intent === 'preview') return { scope: intent, revision: working, editable: true };
  if (intent === 'history' || intent === 'recovery') {
    const revision = access[intent];
    if (revision) return { scope: intent, revision, editable: false };
  }
}

// Navigation state is deliberately absent from assetDestination.
export function returnPath(value: unknown) {
  const fallback = '/discover';
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\#\x00-\x1f\x7f]|%(?:0[ad]|5c)/i.test(value)
  )
    return fallback;
  const [path] = value.split('?');
  if (
    !['/discover', '/workspace', '/favorites', '/community', '/moderation-notices', '/admin/reports'].includes(
      path,
    ) &&
    !(path.startsWith('/authors/') && uuid.test(path.slice(9)))
  )
    return fallback;
  const parsed = new URL(value, 'https://local.invalid');
  if (parsed.origin !== 'https://local.invalid' || parsed.pathname !== path) return fallback;
  for (const name of [...parsed.searchParams.keys()]) {
    if (
      ![
        'q',
        'mode',
        'topic',
        'type',
        'tag',
        'days',
        'sort',
        'scope',
        'feed',
        'saved',
        'view',
        'page',
        'cursor',
        'status',
        'deleted',
        'duplicates',
        'after',
        'focus',
        'depth',
        'limit',
        'group',
        'layout',
        'topic_id',
        'page_size',
        'aggregate',
        'subtype',
      ].includes(name)
    )
      parsed.searchParams.delete(name);
  }
  return parsed.pathname + parsed.search;
}
