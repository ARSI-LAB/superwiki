import { useEffect, useState } from 'react';
import type { DesktopApi } from '../shared';
import { api, errorText } from './model';
import { Icon } from './Icon';
import { Button, CopyPrompt, Modal } from './ui';
import { useWorkbench } from './workbench';

type SkillStatus = Awaited<ReturnType<DesktopApi['projectSkillStatus']>>;

const usageRefreshMs = 3_000;
const skills = [
  {
    id: 'find',
    title: '查团队经验',
    prompt: '在 SuperWiki 查看其他人有没有遇到过这个问题',
  },
  {
    id: 'draft',
    title: '整理经验',
    prompt: '用 SuperWiki 把这部分经验分享出去',
  },
  {
    id: 'ask',
    title: '向团队提问',
    prompt: '用 SuperWiki 问问刚刚遇到的这个问题',
  },
];

function SkillUsage() {
  const [count, setCount] = useState<number>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    async function refresh() {
      try {
        const result = await api.wikiUsage();
        if (current) {
          setCount(result);
          setError('');
        }
      } catch (cause) {
        if (current) setError(errorText(cause));
      } finally {
        if (current) timer = window.setTimeout(refresh, usageRefreshMs);
      }
    }
    void refresh();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <div className="project-skill-usage">
      <p className="project-skill-count" role="status">
        <span>近 7 天触发</span>
        {count === undefined ? <span>{error ? '暂不可用' : '正在读取…'}</span> : <strong>{count} 次</strong>}
      </p>
      {error && (
        <p className="error" role="alert">
          无法更新 Skill 统计。{error}
        </p>
      )}
    </div>
  );
}

function needsUpdate(status: SkillStatus) {
  return status.installed && (status.needsInstall || status.conflicts.length > 0);
}

function updateSkill(status: SkillStatus) {
  return api.installProjectSkill(status.comparisons.map(({ name, hash }) => ({ name, hash })));
}

function SkillChanges({
  status,
  setStatus,
}: {
  status: SkillStatus;
  setStatus?: (value: SkillStatus) => void;
}) {
  const { run, busy } = useWorkbench();
  return (
    <details className="skill-changes">
      <summary>已保留 {status.conflicts.length} 个本地修改的文件 · 查看差异</summary>
      {status.comparisons.map((file) => (
        <details key={file.name}>
          <summary>{file.name}</summary>
          <pre className="wiki-diff">{file.patch}</pre>
          <details>
            <summary>查看两份完整文件</summary>
            <h3>本地版本</h3>
            <pre>{file.current}</pre>
            <h3>SuperWiki 提供的版本</h3>
            <pre>{file.distributed}</pre>
          </details>
          <p>
            替换前将备份到 .superwiki/state/skill-backups/{file.hash}/{file.name}
          </p>
          {setStatus && (
            <div className="actions skill-replace-actions">
              <Button
                disabled={busy}
                action={() =>
                  run(async () =>
                    setStatus(await api.installProjectSkill([{ name: file.name, hash: file.hash }])),
                  )
                }
              >
                备份我的修改并使用 SuperWiki 提供的版本
              </Button>
            </div>
          )}
        </details>
      ))}
    </details>
  );
}

function useSkillStatus() {
  const [status, setStatus] = useState<SkillStatus>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    api.projectSkillStatus().then(
      (value) => {
        if (current) setStatus(value);
      },
      (cause) => {
        if (current) setError(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, []);
  return { status, setStatus, error, setError };
}

export function SkillUpdatePrompt() {
  const { run, busy } = useWorkbench();
  const { status, setStatus } = useSkillStatus();
  if (!status || !needsUpdate(status)) return null;
  const close = () => setStatus(undefined);
  return (
    <Modal
      title="更新项目 Skill？"
      close={close}
      preventCancel={busy}
      actions={
        <>
          <Button disabled={busy} action={close}>
            稍后再说
          </Button>
          <Button
            kind="primary"
            pending={busy}
            pendingLabel="正在更新…"
            action={() =>
              run(async () => {
                setStatus(await updateSkill(status));
              })
            }
          >
            {status.conflicts.length ? '备份并更新' : '更新 Skill'}
          </Button>
        </>
      }
    >
      <p>项目中的 superwiki Skill 与当前应用提供的版本不一致。你也可以稍后在「设置 → 当前项目」中更新。</p>
      {!!status.conflicts.length && (
        <>
          <p>更新会先备份本地修改，再替换为 SuperWiki 提供的版本。</p>
          <SkillChanges status={status} />
        </>
      )}
    </Modal>
  );
}

export function ProjectSkill({ setup = false }: { setup?: boolean }) {
  const { run, busy } = useWorkbench();
  const { status, setStatus, error, setError } = useSkillStatus();
  const [installing, setInstalling] = useState(false);
  const update = !setup && status && needsUpdate(status);
  return (
    <>
      <div className="skill-summary">
        <h2 id={setup ? undefined : 'project-skill-heading'}>{setup ? '项目 Agent Skill' : '项目 Skill'}</h2>
        <span
          role="status"
          className={setup ? 'skill-state' : 'status'}
          data-tone={
            status?.needsInstall || status?.conflicts.length ? 'warning' : status ? 'success' : 'neutral'
          }
        >
          {status
            ? status.needsInstall
              ? update
                ? '可更新'
                : '待安装'
              : status.conflicts.length
                ? '使用本地版本'
                : '已安装'
            : error
              ? '检查失败'
              : '正在检查…'}
        </span>
      </div>
      {setup ? (
        <p>让项目中的 Agent 查阅团队 Wiki、起草经验分享。可稍后在「设置 → 当前项目」中管理。</p>
      ) : (
        <>
          <p className="project-skill-prompt-hint">将提示词复制到当前任务的 Agent 会话。</p>
          <ul className="project-skill-capabilities" role="list">
            {skills.map(({ id, title, prompt }) => (
              <li key={id}>
                <strong id={`skill-prompt-${id}`}>{title}</strong>
                <div className="project-skill-prompt">
                  <span>{prompt}</span>
                  <CopyPrompt iconOnly text={prompt} describedBy={`skill-prompt-${id}`} disabled={busy} />
                </div>
              </li>
            ))}
          </ul>
          <div className="project-skill-meta">
            <div className="project-skill-location">
              <span>安装位置</span> <code>.agents/skills/superwiki/</code>
            </div>
            <SkillUsage />
          </div>
        </>
      )}
      {!!status?.conflicts.length && <SkillChanges status={status} setStatus={setStatus} />}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {update && !!status?.conflicts.length && <p>更新前会备份本地修改的文件。</p>}
      {(update || status?.needsInstall || error) && (
        <Button
          disabled={busy}
          pending={installing}
          pendingLabel={update ? '正在更新…' : '正在安装…'}
          action={() =>
            run(async () => {
              setInstalling(true);
              try {
                setStatus(await (update ? updateSkill(status) : api.installProjectSkill([])));
                setError('');
              } catch (cause) {
                setError(errorText(cause));
              } finally {
                setInstalling(false);
              }
            })
          }
        >
          {update ? (status?.conflicts.length ? '备份并更新' : '更新 Skill') : '安装 Skill'}
        </Button>
      )}
    </>
  );
}

export function SkillSetup() {
  const { home, go, busy } = useWorkbench();
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="access-page connection-complete">
        <header className="connection-result">
          <span className="connection-check">
            <Icon name="check" />
          </span>
          <div>
            <p className="connection-label">项目已连接</p>
            <h1>{home.team?.title}</h1>
            <p className="connection-path">
              <Icon name="folder" />
              {home.project?.dir}
            </p>
          </div>
          <Button kind="primary" disabled={busy} action={() => go('/home')}>
            进入项目 <Icon name="right" />
          </Button>
        </header>
        <section className="skill-setup" aria-label="项目 Agent Skill">
          <ProjectSkill setup />
        </section>
      </div>
    </main>
  );
}
