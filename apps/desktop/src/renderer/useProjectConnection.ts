import { useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../shared';
import { api, errorText } from './model';
export type Directory = Awaited<ReturnType<DesktopApi['inspectDirectory']>>;
type Catalog = Awaited<ReturnType<DesktopApi['inspectWikiRepository']>> & {
  repo: string;
  revision: number;
  error?: string;
};
export type StepState = '可选' | '待选择' | '待添加' | '待就绪' | '检查中' | '需处理' | '已完成';

export function useDirectory(initialDir?: string) {
  const [project, setProject] = useState<Directory>();
  const [checkingDir, setCheckingDir] = useState(!!initialDir);
  const [dirError, setDirError] = useState('');
  const request = useRef<symbol | undefined>(undefined);
  async function inspect(dir: string) {
    const id = Symbol();
    request.current = id;
    setCheckingDir(true);
    setDirError('');
    try {
      const next = await api.inspectDirectory(dir);
      if (request.current !== id) return;
      setProject(next);
      return next;
    } catch (cause) {
      if (request.current === id) {
        setProject(undefined);
        setDirError(errorText(cause));
      }
    } finally {
      if (request.current === id) setCheckingDir(false);
    }
  }
  useEffect(() => {
    if (initialDir) void inspect(initialDir);
    return () => {
      request.current = undefined;
    };
  }, [initialDir]);
  return { project, checkingDir, dirError, inspect };
}
export function useCatalog(wiki: string, initialId: string, project?: Directory) {
  const [projectId, setProjectId] = useState(initialId);
  const [catalog, setCatalog] = useState<Catalog>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    if (wiki)
      api
        .inspectWikiRepository(wiki)
        .then((result) => {
          if (!current) return;
          setCatalog({ repo: wiki, revision, ...result });
          if (result.initializationReason || result.permissionError) return;
          const { projects } = result;
          setProjectId((id) =>
            projects.some((p) => p.id === id)
              ? id
              : project?.repo === wiki && projects.some((p) => p.id === project.projectId)
                ? project.projectId!
                : projects.length === 1
                  ? projects[0]!.id
                  : '',
          );
        })
        .catch((cause) => {
          if (current)
            setCatalog({
              repo: wiki,
              revision,
              projects: [],
              permissionError: null,
              error: errorText(cause),
            });
        });
    return () => {
      current = false;
    };
  }, [wiki, revision, project?.repo, project?.projectId]);

  const list = catalog?.repo === wiki && catalog.revision === revision ? catalog : undefined;

  return { projectId, setProjectId, list, refresh: () => setRevision((n) => n + 1) };
}
export function connectionState({
  project,
  checkingDir,
  dirError,
  wiki,
  projectId,
  list,
  login,
  pending,
  canJoin,
  connecting,
  joinError,
}: {
  project?: Directory;
  checkingDir: boolean;
  dirError: string;
  wiki: string;
  projectId: string;
  list?: Catalog;
  login?: string;
  pending: boolean;
  canJoin: boolean;
  connecting: boolean;
  joinError: string;
}) {
  const selected = list?.projects.find((p) => p.id === projectId);
  const conflict = !!(project?.repo && wiki && project.repo.toLowerCase() !== wiki.toLowerCase());
  const existing = !!(
    project?.memberLogin &&
    wiki &&
    !conflict &&
    project.projectId === projectId &&
    (selected || list?.error || list?.permissionError)
  );
  const canSync = !!(
    selected &&
    canJoin &&
    !list?.permissionError &&
    !list?.error &&
    !list?.initializationReason
  );
  const newMember = existing && login && project.memberLogin !== login.toLowerCase() ? login : undefined;
  const rejoin = !!newMember && canSync;
  const bound = existing && !rejoin;
  const switching = !!(project?.memberLogin && selected && (conflict || selected.id !== project.projectId));
  const canConnect = !!(!checkingDir && project && wiki && !pending && (bound || canSync));

  const emptyWiki =
    !!list && !list.error && !list.permissionError && !list.initializationReason && !list.projects.length;
  const wikiState: StepState = !wiki
    ? '待选择'
    : !list
      ? '检查中'
      : list.error || list.permissionError || list.initializationReason
        ? '需处理'
        : '已完成';
  const projectState: StepState =
    wikiState !== '已完成' ? '待就绪' : emptyWiki ? '待添加' : selected ? '已完成' : '待选择';
  const directoryState: StepState = checkingDir
    ? '检查中'
    : dirError
      ? '需处理'
      : project
        ? '已完成'
        : '待选择';
  const connectionProblem = connecting
    ? ''
    : dirError
      ? '请重新选择本地项目仓库'
      : joinError
        ? '连接尚未完成'
        : !bound && list?.permissionError
          ? '需要知识库的 Write 权限'
          : !bound && list?.error
            ? '请检查知识库地址或访问权限'
            : !bound && selected && project && !pending && !canJoin
              ? '请检查本机环境'
              : '';
  function connectionStatus() {
    if (connecting) return '正在连接项目…';
    if (checkingDir) return '正在检查本地项目仓库…';
    if (existing && pending) return '正在检查本机环境…';
    if (newMember) return '此目录绑定的是 @' + project?.memberLogin + '，当前登录的是 @' + newMember;
    if (bound) return selected ? '此目录已连接到「' + selected.title + '」' : '可以打开此目录已绑定的项目';
    if (!wiki) return '下一步：选择或创建团队知识库';
    if (!list) return '正在读取项目…';
    if (list.initializationReason) return '请先初始化团队知识库';
    if (!selected) return '请选择要连接的项目';
    if (!project) return '下一步：选择本地项目仓库';
    if (pending) return '正在检查本机环境…';
    if (switching) return '将「' + project.dir + '」切换到「' + selected.title + '」';
    return '将「' + project.dir + '」连接到「' + selected.title + '」';
  }

  function connectionDetail() {
    if (rejoin) return '重新接入后将使用当前登录账号。原成员的草稿会保留。';
    if (newMember) return '可以打开原绑定。切换成员需要网络连接和知识库的 Write 权限。';
    if (conflict) return '连接后会覆盖此目录原有的 ' + project?.repo + ' 绑定。';
    if (bound) return '打开此目录已连接的项目。';
    if (!canJoin && !pending) return '请在下方查看本机环境，处理提示后重新检查。';
    if (switching) return '原项目的个人草稿会保留。你可以随时在项目设置中切换回来。';
    return selected && project ? '同步后即可打开项目首页、知识库和个人工作区。' : '';
  }
  return {
    bound,
    conflict,
    canConnect,
    emptyWiki,
    wikiState,
    projectState,
    directoryState,
    connectionProblem,
    status: connectionStatus(),
    detail: connectionDetail(),
    label: rejoin
      ? '以 @' + newMember + ' 重新接入'
      : bound
        ? '打开已绑定项目'
        : switching
          ? '切换并同步'
          : '连接并同步',
  };
}
