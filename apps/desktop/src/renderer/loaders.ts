import type { LoaderFunctionArgs } from 'react-router-dom';
import { api, errorText, when } from './model';

export type Activity = Awaited<ReturnType<typeof api.activity>>['items'][number];

export async function activityLoader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const view = url.pathname.slice(1) as 'tasks' | 'submissions' | 'bounties' | 'reviews';
  const filter = url.searchParams.get('filter') || 'all';
  let items: Activity[] = [],
    limited = false,
    stale = false,
    error = '',
    meta = '';
  try {
    if (view === 'reviews' || (view === 'bounties' && filter === 'all')) {
      const result = await (view === 'reviews' ? api.reviews() : api.bounties());
      items = result.items;
      limited = result.limited;
    } else {
      const result = await api.activity();
      stale = result.stale;
      error = result.error || '';
      meta = (stale ? 'GitHub 暂时不可读 · 上次刷新 ' : '最近刷新 ') + when(result.refreshedAt);
      items = result.items.filter((a) => {
        if (view === 'tasks') return !!a.myAction;
        if (view === 'submissions') return a.kind === 'submission';
        return a.kind === 'bounty' && (filter === 'authored' ? a.authoredByMe : a.assignedToMe);
      });
    }
  } catch (err) {
    error = errorText(err);
  }
  return { view, filter, items, limited, stale, error, meta };
}

export async function draftsLoader({ request }: LoaderFunctionArgs) {
  const drafts = await api.drafts();
  const selected = new URL(request.url).searchParams.get('file');
  const file = (drafts.find((item) => item.file === selected) ?? drafts[0])?.file;
  return { drafts, draft: file ? await api.draft(file) : null };
}

export async function settingsLoader() {
  const home = await api.home();
  const [info, prompt] = await Promise.allSettled([
    home.project ? api.project() : null,
    api.memberPrompt(),
  ]);
  return { info, prompt };
}

export async function curatorLoader() {
  return api.status((await api.home()).team!.repo);
}
