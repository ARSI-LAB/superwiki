import type { LoaderFunctionArgs } from 'react-router-dom';
import { api } from './model';

export async function draftsLoader({ request }: LoaderFunctionArgs) {
  const drafts = await api.drafts();
  const selected = new URL(request.url).searchParams.get('file');
  const draft = drafts.find((item) => item.file === selected) ?? drafts[0] ?? null;
  return { drafts, draft };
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
