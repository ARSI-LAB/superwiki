import type { LoaderFunctionArgs } from 'react-router-dom';
import type { ActivitySource } from '../shared';
import { api, errorText } from './model';

export async function draftsLoader({ request }: LoaderFunctionArgs) {
  const drafts = await api.drafts();
  const selected = new URL(request.url).searchParams.get('file');
  const draft = drafts.find((item) => item.file === selected) ?? drafts[0] ?? null;
  return { drafts, draft };
}

export async function settingsLoader() {
  const home = await api.home();
  const [info, prompt] = await Promise.allSettled([home.project ? api.project() : null, api.memberPrompt()]);
  return { info, prompt };
}

export async function curatorLoader() {
  return api.status((await api.home()).team!.repo);
}

async function linkedBounty(number: number) {
  try {
    return { item: await api.getBounty(number) };
  } catch (error) {
    return { error: errorText(error) };
  }
}

export async function activityLoader({ request }: LoaderFunctionArgs) {
  const { pathname, searchParams } = new URL(request.url);
  const filter = searchParams.get('filter') || 'all';
  const source: ActivitySource =
    pathname === '/reviews'
      ? 'reviews'
      : pathname === '/bounties' && filter === 'all'
        ? 'bounties'
        : 'personal';
  const number = Number(searchParams.get('item'));
  const linkedItem = Number.isSafeInteger(number) && number > 0 ? number : null;
  const [cached, linkedQuestion] = await Promise.all([
    api.activityCache(source).catch(() => null),
    pathname === '/bounties' && linkedItem ? linkedBounty(linkedItem) : null,
  ]);
  return { filter, source, cached, linkedItem, linkedQuestion };
}
