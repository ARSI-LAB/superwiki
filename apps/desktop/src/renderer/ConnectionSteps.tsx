import { useState } from 'react';
import { Icon } from './Icon';
import { Button, Modal } from './ui';
import type { ProjectConnection, StepState } from './useProjectConnection';
import { WikiPicker } from './WikiPicker';
import { useWorkbench } from './workbench';

function StepStatus({ state, label = state }: { state: StepState; label?: string }) {
  return (
    <span className="setup-step-status" data-state={state} role="img" aria-label={label}>
      {state === '已完成' && <Icon name="check" />}
      {label}
    </span>
  );
}

export function WikiStep({ wiki, create }: { wiki: ProjectConnection['wiki']; create(): void }) {
  const { busy } = useWorkbench();
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <section className="access-row" aria-labelledby="bind-wiki-label">
        <StepStatus state={wiki.state} label={wiki.label} />
        <div className="access-value">
          <h2 id="bind-wiki-label">选择团队知识库</h2>
          <p>{wiki.repo || '使用团队共享的 Wiki 仓库地址。当前 GitHub 账号需要写入权限。'}</p>
        </div>
        <div className="actions">
          <Button kind={wiki.repo ? 'secondary' : 'primary'} disabled={busy} action={() => setChoosing(true)}>
            {wiki.repo ? '更换知识库' : '填入已有 Wiki 地址'}
          </Button>
          {!wiki.repo && (
            <Button kind="link" icon="plus" disabled={busy} action={create}>
              创建团队知识库
            </Button>
          )}
        </div>
      </section>
      {choosing && (
        <WikiPicker
          selected={wiki.repo}
          select={(repo) => {
            wiki.select(repo);
            setChoosing(false);
          }}
          create={create}
          close={() => setChoosing(false)}
        />
      )}
    </>
  );
}

export function ProjectStep({
  projects,
  initialTitle,
  initialize,
}: {
  projects: ProjectConnection['projects'];
  initialTitle?: string;
  initialize(): void;
}) {
  const { busy, run } = useWorkbench();
  const [adding, setAdding] = useState(false);
  const { list, projectId, bound, state, emptyWiki, ready, select, refresh, add } = projects;
  return (
    <>
      <section className="access-row project-row" aria-labelledby="bind-project-label">
        <StepStatus
          state={state}
          label={state === '待就绪' ? (list ? '先检查知识库' : '正在读项目') : state}
        />
        <div className="access-value">
          <h2 id="bind-project-label">选择要连接的项目</h2>
          {!list ? (
            <p role="status">正在读取项目…</p>
          ) : list.permissionError ? (
            <div className="setup-feedback" role="alert">
              <p>{list.permissionError} 获得权限后，点击「刷新项目」重试。</p>
            </div>
          ) : list.initializationReason ? (
            <p role="status">{list.initializationReason} 初始化会写入当前 Wiki 格式。</p>
          ) : list.error ? (
            <div className="setup-feedback" role="alert">
              <p>
                {bound
                  ? '暂时无法读取远端项目列表。你仍可打开本地已绑定的项目。'
                  : '无法读取项目。请检查网络、仓库地址及当前 GitHub 账号的 Write 权限，再点「刷新项目」。'}
              </p>
              <details>
                <summary>查看错误详情</summary>
                {list.error}
              </details>
            </div>
          ) : list.projects.length > 1 ? (
            <div className="project-choice-field">
              <Icon name="folder" />
              <select
                aria-labelledby="bind-project-label"
                value={projectId}
                disabled={busy}
                onChange={(e) => select(e.target.value)}
              >
                <option value="" disabled>
                  请选择项目
                </option>
                {list.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {list.projects.some((other) => other.id !== p.id && other.title === p.title)
                      ? p.title + '（' + p.id + '）'
                      : p.title}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p>{list.projects[0]?.title ?? '知识库中还没有项目'}</p>
          )}
        </div>
        <div className="actions">
          {list?.initializationReason ? (
            <Button disabled={busy} action={initialize}>
              初始化知识库
            </Button>
          ) : (
            <Button
              kind={emptyWiki ? 'primary' : 'link'}
              icon="plus"
              disabled={busy || !ready}
              action={() => run(async () => setAdding(true))}
            >
              添加项目
            </Button>
          )}
          <button
            type="button"
            className="link refresh-projects"
            aria-label="刷新项目"
            title="刷新项目"
            disabled={busy || !list}
            onClick={refresh}
          >
            <Icon name="refresh" />
          </button>
        </div>
      </section>
      {adding && list && (
        <AddProject wiki={list.repo} initialTitle={initialTitle} add={add} close={() => setAdding(false)} />
      )}
    </>
  );
}

function AddProject({
  wiki,
  initialTitle,
  add,
  close,
}: {
  wiki: string;
  initialTitle?: string;
  add(title: string): Promise<void>;
  close(): void;
}) {
  const { busy, run } = useWorkbench();
  return (
    <Modal
      title="添加项目"
      close={close}
      preventCancel={busy}
      actions={
        <>
          <Button disabled={busy} action={close}>
            取消
          </Button>
          <Button
            type="submit"
            form="add-project"
            kind="primary"
            disabled={busy}
            pending={busy}
            pendingLabel="正在创建…"
          >
            创建项目
          </Button>
        </>
      }
    >
      <form
        id="add-project"
        onSubmit={(event) => {
          event.preventDefault();
          const title = String(new FormData(event.currentTarget).get('title')).trim();
          run(async () => {
            await add(title);
            close();
          });
        }}
      >
        <p className="setup-note">此项目将添加到 {wiki}。</p>
        <label>
          项目名称
          <input
            name="title"
            required
            pattern={'.*\\S.*'}
            title="请输入项目名称"
            defaultValue={initialTitle ?? ''}
          />
        </label>
      </form>
    </Modal>
  );
}

export function DirectoryStep({
  directory,
  previousDir,
}: {
  directory: ProjectConnection['directory'];
  previousDir?: string;
}) {
  const { busy } = useWorkbench();
  const { project, checkingDir, dirError, conflict, state, pick } = directory;
  const gitError = /git/i.test(dirError);
  return (
    <section className="access-row" aria-labelledby="bind-directory-label">
      <StepStatus state={state} label={dirError ? '请重选目录' : conflict ? '已连到其他库' : state} />
      <div className="access-value">
        <h2 id="bind-directory-label">选择本地项目仓库</h2>
        <p>
          {project?.dir ??
            (previousDir ? (
              '上次的目录：' + previousDir
            ) : (
              <>
                选择这个项目在本机的 Git 仓库根目录。团队知识会同步到该目录下的 <code>.superwiki/</code>。
              </>
            ))}
        </p>
        {dirError && (
          <div role="alert" className="setup-feedback">
            <strong>无法使用这个目录</strong>
            <p>{gitError ? '请选择包含项目代码的 Git 仓库，或先将代码克隆到本机。' : dirError}</p>
            {gitError && (
              <details>
                <summary>查看错误详情</summary>
                {dirError}
              </details>
            )}
          </div>
        )}
      </div>
      <Button disabled={busy || checkingDir} action={pick}>
        {project ? '更换仓库' : '选择本地仓库'}
      </Button>
    </section>
  );
}
