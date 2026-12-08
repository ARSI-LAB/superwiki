import { useEffect, useState } from 'react';
import type { DesktopApi } from '../shared';
import { api, errorText } from './model';
import { Icon } from './Icon';
import { Button } from './ui';
import { useWorkbench } from './workbench';

type SkillStatus = Awaited<ReturnType<DesktopApi['projectSkillStatus']>>;

export function ProjectSkill({ setup = false }: { setup?: boolean }) {
  const { run, busy } = useWorkbench();
  const [status, setStatus] = useState<SkillStatus>();
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');
  const update = !setup && status?.installed && (status.needsInstall || status.conflicts.length > 0);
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
  return (
    <>
      <div className="skill-summary">
        {setup && <h2>项目 Agent Skill</h2>}
        <span role="status" className="skill-state">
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
      <p>让项目中的 Agent 查阅团队 Wiki、起草经验分享。{setup && '可稍后在项目设置中管理。'}</p>
      {!setup && (
        <p>
          安装位置 <code>.agents/skills/superwiki/</code>
        </p>
      )}
      {!!status?.conflicts.length && (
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
            </details>
          ))}
        </details>
      )}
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
                const replacements = update
                  ? status.comparisons.map(({ name, hash }) => ({ name, hash }))
                  : [];
                setStatus(await api.installProjectSkill(replacements));
                setError('');
              } catch (cause) {
                setError(errorText(cause));
              } finally {
                setInstalling(false);
              }
            })
          }
        >
          {update ? '更新 Skill' : '安装 Skill'}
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
