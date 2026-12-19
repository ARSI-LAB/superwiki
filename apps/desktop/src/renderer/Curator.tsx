import { useMemo, useState } from 'react';
import { AutomationHeader, AutomationNotice, AutomationReport, AutomationTasks } from './Automation';
import { markdown } from './markdown';
import { MarkdownArticle } from './SharePreview';
import { TeamTaskCard, teamTasks } from './TeamTaskCard';
import { validSchedule } from './TaskPanel';
import { api, curatorOwnerHint, labels } from './model';
import { Button, CompactTime, External } from './ui';
import { Icon } from './Icon';
import { useLoaderData } from 'react-router-dom';
import type { curatorLoader } from './loaders';
import { teamFailures, useAutomationPage } from './useAutomationStatus';
import { useSettingsSave } from './useSettingsSave';
import { useWorkbench } from './workbench';

const kinds = ['submission', 'dreaming', 'bounty', 'reviewSkill'] as const;
type Kind = (typeof kinds)[number];
type TeamStatus = Awaited<ReturnType<typeof api.status>>;

function TeamHistory({ status }: { status: TeamStatus }) {
  const scans = kinds
    .flatMap((kind) => {
      const row = status.history?.[kind];
      return row?.lastRun ? [{ kind, at: row.lastRun }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  return (
    <section className="assistant-inbox" aria-label="团队运行记录">
      <h2>各任务最近运行时间</h2>
      {!scans.length && <p>暂无任务运行记录。</p>}
      {scans.map(({ kind, at }) => (
        <div className="team-record" key={kind}>
          <Icon name={teamTasks[kind].icon} />
          <span>{teamTasks[kind].title}</span>
          <CompactTime value={at} />
        </div>
      ))}
      {status.recent.length > 0 && (
        <>
          <h2>最近处理</h2>
          {status.recent.map((item) => (
            <div key={item.url} className="team-record">
              <External kind="link" url={item.url}>
                {item.kind === 'submission' ? 'PR' : 'Issue'} #{item.number}
              </External>
              <span>{item.summary}</span>
              <CompactTime value={item.at} />
            </div>
          ))}
        </>
      )}
    </section>
  );
}

function WikiReport({ report }: { report?: TeamStatus['dreaming'] }) {
  const preview = report?.counts ? undefined : report?.summary;
  const excerpt = useMemo(() => {
    if (!preview) return;
    const doc = new DOMParser().parseFromString(markdown(preview), 'text/html');
    return doc.body.textContent?.trim();
  }, [preview]);
  if (!report)
    return (
      <AutomationReport
        title="整理团队知识库"
        hint="把成员经验整理成团队可复用的知识。首次整理后，这里会显示页面变化和引用校验结果。"
      />
    );
  const { counts, summary } = report;
  return (
    <AutomationReport
      title="团队知识库整理结果"
      at={report.preparedAt}
      metrics={counts && { 新增页面: counts.added, 更新页面: counts.updated, 已验证引用: counts.verified }}
      hint={excerpt}
    >
      <MarkdownArticle body={summary} label="团队整理摘要" />
      <div className="actions">
        {report.conflicts?.map((url) => (
          <External key={url} url={url}>
            查看裁决 {url.includes('/pull/') ? 'PR' : 'Issue'} #{url.split('/').at(-1)}
          </External>
        ))}
        {report.questions?.map((url) => (
          <External key={url} url={url}>
            查看求证 Issue #{url.split('/').at(-1)}
          </External>
        ))}
      </div>
    </AutomationReport>
  );
}

export function Curator() {
  const { busy, run, report, home, automation } = useWorkbench();
  const initial = useLoaderData<typeof curatorLoader>();
  const { status, setStatus, readError } = useAutomationPage(automation.curator, initial);
  const { saveSetting, saveError, saving } = useSettingsSave();
  const { repo } = status;
  const [requesting, setRequesting] = useState<Kind>();
  const [starting, setStarting] = useState(false);
  const [stopPid, setStopPid] = useState<number>();
  const stopping = status.running && (status.stopping || (stopPid !== undefined && status.pid === stopPid));

  const selected = kinds.filter((kind) => status.tasks[kind]);
  const hasTasks = selected.length > 0;
  function start() {
    if (!validSchedule()) return;
    run(async () => {
      setStarting(true);
      setStopPid(undefined);
      try {
        setStatus(await api.start(repo));
      } finally {
        setStarting(false);
      }
    });
  }
  function stop() {
    run(async () => {
      setStopPid(status.pid);
      try {
        await api.controlCurator(repo, 'stop');
        setStatus(await api.status(repo));
      } catch (error) {
        setStopPid(undefined);
        throw error;
      }
      report('已请求停止，当前处理结束后将关闭团队自动化');
    });
  }

  function scan(kind: Kind) {
    if (!validSchedule()) return;
    run(async () => {
      setRequesting(kind);
      try {
        await api.controlCurator(repo, 'scan', kind);
        setStatus(await api.status(repo));
        report('已请求' + teamTasks[kind].title);
      } finally {
        setRequesting(undefined);
      }
    });
  }
  const failed = readError ? [] : teamFailures(status);
  const background = status.running ? '运行中' : '已关闭';
  const state = readError
    ? '暂无法读取状态'
    : status.lastError
      ? background + ' · ' + (failed.length ? failed.length + ' 项失败' : '任务异常')
      : background;
  const retryDisabled = busy || !!stopping || !!status.scanningOnce || !!saveError;
  return (
    <div className="assistant-page automation-page">
      <AutomationHeader
        title={labels.curator}
        active={status.running}
        state={state}
        warning={!!readError || !!status.lastError}
        lastEnabledAt={status.lastEnabledAt}
        startLabel="开启团队自动化"
        pending={starting ? '正在启动…' : stopping ? '正在停止…' : undefined}
        disabled={busy || !!status.scanningOnce || (!status.running && (!hasTasks || !!saveError))}
        onToggle={status.running ? stop : start}
      >
        <p>关闭团队自动化会保留当前任务选择和运行频率。</p>
      </AutomationHeader>
      <WikiReport report={status.dreaming} />
      {saveError && <AutomationNotice context="设置未保存" error={saveError} />}
      {readError && (
        <AutomationNotice context="状态读取失败" error={readError}>
          <Button
            kind="link"
            icon="refresh"
            disabled={busy}
            action={() => run(async () => setStatus(await api.status(repo)))}
          >
            重试
          </Button>
        </AutomationNotice>
      )}
      {!readError && status.lastError && (
        <AutomationNotice
          context={failed.length === 1 ? teamTasks[failed[0]].title + '失败' : '团队任务异常'}
          error={status.lastError}
        >
          {failed.map((kind) => (
            <Button kind="link" key={kind} icon="refresh" disabled={retryDisabled} action={() => scan(kind)}>
              {failed.length === 1 ? '重试' : '重试' + teamTasks[kind].title}
            </Button>
          ))}
        </AutomationNotice>
      )}
      {status.scanningOnce && (
        <p className="assistant-notice" role="status">
          正在手动运行一次。
        </p>
      )}
      <AutomationTasks
        selected={status.running ? selected.length : 0}
        total={kinds.length}
        saving={saving}
        lastEnabledAt={status.lastEnabledAt}
        history={<TeamHistory status={status} />}
      >
        {kinds.map((kind) => (
          <TeamTaskCard
            key={repo + kind + (home.project?.dir ?? '')}
            kind={kind}
            failed={failed.includes(kind)}
            status={status}
            update={setStatus}
            stopping={Boolean(stopping)}
            scan={() => scan(kind)}
            requesting={requesting === kind}
            saveFailed={!!saveError}
            saveSetting={saveSetting}
          />
        ))}
      </AutomationTasks>
      {!status.running && (
        <>
          <p className="assistant-notice">
            {hasTasks
              ? '开启团队自动化将恢复' +
                selected.map((kind) => teamTasks[kind].title).join('、') +
                '。也可以单独打开任务开关。'
              : '打开任务开关即可启动对应的自动化。'}
          </p>
          <p className="assistant-notice owner-hint">{curatorOwnerHint}</p>
        </>
      )}
    </div>
  );
}
