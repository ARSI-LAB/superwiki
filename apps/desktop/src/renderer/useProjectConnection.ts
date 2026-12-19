import { useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../shared';
import { useEnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { api, errorText } from './model';
import { useWorkbench } from './workbench';

type Directory = Awaited<ReturnType<DesktopApi['inspectDirectory']>>;
type Catalog = Awaited<ReturnType<DesktopApi['inspectWikiRepository']>> & {
  repo: string;
  revision: number;
  error?: string;
};
export type StepState = '待选择' | '待添加' | '待就绪' | '检查中' | '需处理' | '已完成';

export function useConnectionEnvironment() {
  const diagnostics = useEnvironmentDiagnostics(true);
  const git = diagnostics.tools.find((item) => item.tool === 'git');
  const gh = diagnostics.tools.find((item) => item.tool === 'gh');
  const canJoin = !diagnostics.pending && !!git?.version && !!gh?.login;
  return { diagnostics, git, gh, canJoin };
}

function useDirectory(initialDir?: string) {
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
  const directoryState: StepState = checkingDir
    ? '检查中'
    : dirError
      ? '需处理'
      : project
        ? '已完成'
        : '待选择';
  return { project, checkingDir, dirError, directoryState, inspect };
}

// Repository inspection is independent of the local directory. Resolve its
// saved binding against the current list without another network request.
function useCatalog(wiki: string, preferred: string, project?: Directory) {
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
  }, [wiki, revision]);

  const list = catalog?.repo === wiki && catalog.revision === revision ? catalog : undefined;

  const ready = !!list && !list.error && !list.permissionError && !list.initializationReason;
  const conflict = !!(project?.repo && wiki && project.repo.toLowerCase() !== wiki.toLowerCase());
  const boundId = conflict ? null : project?.projectId;
  const selected = ready
    ? (list.projects.find((p) => p.id === preferred) ??
      list.projects.find((p) => p.id === boundId) ??
      (list.projects.length === 1 ? list.projects[0] : undefined))
    : undefined;
  // On a failed lookup, retain the chosen ID so the existing local binding can open offline.
  const projectId = ready ? (selected?.id ?? '') : preferred || boundId || '';
  const emptyWiki = ready && !list.projects.length;
  const wikiState: StepState = !wiki ? '待选择' : !list ? '检查中' : ready ? '已完成' : '需处理';
  const projectState: StepState = !ready ? '待就绪' : emptyWiki ? '待添加' : selected ? '已完成' : '待选择';
  return {
    wiki,
    list,
    ready,
    conflict,
    selected,
    projectId,
    emptyWiki,
    wikiState,
    projectState,
    refresh: () => setRevision((n) => n + 1),
  };
}

function connectionState(
  directory: ReturnType<typeof useDirectory>,
  catalog: ReturnType<typeof useCatalog>,
  environment: ReturnType<typeof useConnectionEnvironment>,
  connecting: boolean,
  joinError: string,
) {
  const { project, checkingDir, dirError } = directory;
  const { wiki, list, selected, projectId, conflict } = catalog;
  const {
    canJoin,
    gh,
    diagnostics: { pending },
  } = environment;
  const login = gh?.login;
  const existing = !!(
    project?.memberLogin &&
    wiki &&
    !conflict &&
    project.projectId === projectId &&
    (selected || list?.error || list?.permissionError)
  );
  const canSync = !!selected && canJoin;
  const newMember = existing && login && project.memberLogin !== login.toLowerCase() ? login : undefined;
  const rejoin = !!newMember && canSync;
  const bound = existing && !rejoin;
  const switching = !!(project?.memberLogin && selected && (conflict || selected.id !== project.projectId));
  const canConnect = !!(!checkingDir && project && wiki && !pending && (bound || canSync));

  function connectionProblem() {
    if (connecting) return '';
    if (dirError) return '请重新选择本地项目仓库';
    if (joinError) return '连接尚未完成';
    if (bound) return '';
    if (list?.permissionError) return '需要知识库的 Write 权限';
    if (list?.error) return '请检查知识库地址或访问权限';
    return selected && project && !pending && !canJoin ? '请检查本机环境' : '';
  }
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
    if (switching) return '原项目的个人草稿会保留。你可以随时在「设置 → 当前项目」中切换回来。';
    return selected && project ? '同步后即可打开项目首页、知识库和个人工作区。' : '';
  }
  return {
    bound,
    canConnect,
    connectionProblem: connectionProblem(),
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

export function useProjectConnection(initial: { dir?: string; repo: string; projectId: string }) {
  const { run } = useWorkbench();
  const environment = useConnectionEnvironment();
  const { diagnostics, gh } = environment;
  const login = gh?.login;
  const directory = useDirectory(initial.dir);
  const { project, inspect } = directory;
  const [wiki, setWiki] = useState(initial.repo);
  const [preferred, setPreferred] = useState(initial.projectId);
  const catalog = useCatalog(wiki, preferred, project);
  const { list, projectId, refresh, wikiState } = catalog;
  const [joinError, setJoinError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const state = connectionState(directory, catalog, environment, connecting, joinError);

  async function open(dir: Directory) {
    if (!dir.repo || !dir.projectId) return;
    await api.openDirectory(dir.dir, dir.repo, dir.projectId);
    window.location.reload();
  }
  function pickProject() {
    run(async () => {
      const dir = await api.chooseDirectory();
      if (!dir) return;
      setJoinError('');
      const next = await inspect(dir);
      if (!next) return;
      if (next.repo && (!wiki || next.repo.toLowerCase() === wiki.toLowerCase())) {
        setWiki(next.repo);
        setPreferred(wiki && projectId ? projectId : (next.projectId ?? ''));
        if (
          !wiki &&
          next.memberLogin &&
          !diagnostics.pending &&
          (!login || next.memberLogin === login.toLowerCase())
        )
          await open(next);
      }
    });
  }
  function selectWiki(repo: string) {
    if (repo === wiki) {
      setJoinError('');
      return;
    }
    setWiki(repo);
    refreshProjects('');
  }
  function selectProject(id: string) {
    setJoinError('');
    setPreferred(id);
  }
  function refreshProjects(id = projectId) {
    selectProject(id);
    refresh();
  }
  async function addProject(title: string) {
    if (!list || !catalog.ready) return;
    if (list.projects.some((p) => p.title === title))
      throw Error('此项目已存在，请选择已有项目或更换项目名称。');
    const added = await api.addWikiProject(wiki, title);
    refreshProjects(added.projectId);
  }
  function connect() {
    if (!project || !state.canConnect) return;
    setJoinError('');
    run(async () => {
      setConnecting(true);
      try {
        if (state.bound) return await open(project);
        const joined = await api.join(project.dir, wiki, projectId, login);
        sessionStorage.setItem(
          'offerProjectSkill',
          JSON.stringify([joined.projectDir, joined.repo, joined.projectId]),
        );
        window.location.reload();
      } catch (cause) {
        setJoinError(errorText(cause));
        // Files may have changed after the user selected the directory.
        await inspect(project.dir);
      } finally {
        setConnecting(false);
      }
    });
  }
  return {
    environment,
    wiki: {
      repo: wiki,
      state: wikiState,
      select: selectWiki,
      label: list?.permissionError
        ? '权限不足'
        : list?.initializationReason
          ? '待初始化'
          : list?.error
            ? '无法读取'
            : wikiState,
    },
    projects: {
      list,
      projectId,
      emptyWiki: catalog.emptyWiki,
      ready: catalog.ready,
      state: catalog.projectState,
      bound: state.bound,
      select: selectProject,
      add: addProject,
      refresh: () => refreshProjects(),
    },
    directory: {
      project,
      checkingDir: directory.checkingDir,
      dirError: directory.dirError,
      conflict: catalog.conflict,
      state: directory.directoryState,
      pick: pickProject,
    },
    connection: { ...state, connecting, joinError, connect },
  };
}

export type ProjectConnection = ReturnType<typeof useProjectConnection>;
