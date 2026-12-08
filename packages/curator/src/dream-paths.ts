import { checkWikiPath } from '@superwiki/core';

export function formalPath(project: string, path: string) {
  checkWikiPath(path, new Map());
  const [id, area] = path.split('/');
  return (
    id === project &&
    !!area &&
    !['members', 'curator', 'format.md'].includes(area.toLowerCase()) &&
    path.split('/').every((s) => !s.startsWith('.'))
  );
}
export function actionPath(path: string) {
  return /^(?:questions|conflicts)\/[a-z0-9][a-z0-9-]{0,95}\.md$/.test(path);
}
