import type { LoaderFunctionArgs } from 'react-router-dom';
import { api, errorText } from './model';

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

export async function bountyLoader({ request }: LoaderFunctionArgs) {
  const number = Number(new URL(request.url).searchParams.get('item'));
  if (!Number.isSafeInteger(number) || number < 1) return null;
  try { return { item: await api.getBounty(number) }; }
  catch (error) { return { error: errorText(error) }; }
}
