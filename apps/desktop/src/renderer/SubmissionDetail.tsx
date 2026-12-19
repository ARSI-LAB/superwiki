import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { wikiCitation } from '@superwiki/core/wiki-links';
import type { ActivityItem } from './activity-list';
import { api, errorText } from './model';
import { Button, CopyPrompt } from './ui';
import { useWorkbench } from './workbench';

const decisions: Record<string, string> = {
  APPROVED: '通过审阅',
  CHANGES_REQUESTED: '要求修改',
  DISMISSED: '审阅已撤销',
  COMMENTED: '评论',
};
export function SubmissionDetail({ item }: { item: ActivityItem }) {
  const { run, home, chat, busy, reader, go } = useWorkbench();
  const navigate = useNavigate();
  const [patch, setPatch] = useState<Awaited<ReturnType<typeof api.submissionDiff>>>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState('');
  const [local, setLocal] = useState('');
  const team = home.team;
  const link = item.entryUrl;
  const ref = team && link ? wikiCitation(link, team.repo, team.projectId) : null;
  const merged = item.state === 'merged';
  const closed = item.state === 'closed';
  useEffect(() => {
    if (!merged) return;
    let current = true;
    void api
      .project()
      .then((p) => {
        if (current) setLocal(p?.snapshot?.commit ?? '');
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [merged]);
  async function inspect() {
    setLoading(true);
    setFailure('');
    try {
      setPatch(await api.submissionDiff(item.number, item.head!));
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setLoading(false);
    }
  }
  function open() {
    run(async () => {
      setFailure('');
      const snapshot = await api.sync();
      if (snapshot.stale) {
        setFailure('未能同步，已保留本地快照。请重试或打开 GitHub 合入内容。');
        return;
      }
      setLocal(snapshot.commit);
      const { entries } = await api.knowledge();
      const file = entries.find((e) => e.path === ref?.path);
      if (ref && !file) {
        setFailure('当前知识库已没有这篇文章，请打开合入内容核对原版。');
        return;
      }
      reader.current.selection = { query: '', article: file?.path ?? '', browsingResults: false };
      reader.current.position = { key: '', top: 0 };
      await navigate('/knowledge');
    });
  }
  return (
    <section className="submission-progress" aria-label="分享进度">
      <ol>
        {[
          '已提交',
          item.approved
            ? '已通过审阅'
            : item.state === 'changes-requested'
              ? '需修改'
              : closed || merged
                ? '无通过记录'
                : '等待审阅',
          merged ? '已合并' : closed ? '已关闭' : '待合并',
          ...(merged && ref ? [local === ref.commit ? '本地已同步' : '同步到本地'] : []),
        ].map((label, i) => (
          <li
            key={label}
            data-done={i === 0 || (i === 1 ? item.approved : i === 2 ? merged : local === ref?.commit)}
          >
            {label}
          </li>
        ))}
      </ol>
      {merged && (
        <div className="reuse-actions">
          {ref && (
            <p className="meta" role="status">
              阅读时同步到最新版本，复制或引用时保留合并时的原文链接。
            </p>
          )}
          <div className="actions">
            <Button kind="primary" disabled={busy} action={open}>
              {ref ? '同步并查看知识' : '同步并打开知识库'}
            </Button>
            {link && (
              <CopyPrompt text={link} kind="secondary" label="复制固定链接" copiedLabel="已复制链接" />
            )}
            {ref && (
              <Button
                disabled={busy}
                action={() => {
                  if (!chat.draft.includes(ref.url))
                    chat.setDraft(
                      [chat.draft, '请根据这篇团队知识说明适用条件和操作步骤：' + ref.url]
                        .filter(Boolean)
                        .join('\n'),
                    );
                  go('/ask');
                }}
              >
                引用到 Agent 草稿
              </Button>
            )}
          </div>
        </div>
      )}
      {!!item.reviews?.length && (
        <>
          <h3>最近审阅</h3>
          {item.reviews.map((row, index) => (
            <div className="review-row" key={index}>
              <strong>@{row.login}</strong> · {decisions[row.state] ?? row.state}
              {row.outdated ? '（较早版本）' : ''}
              {row.body && <p>{row.body}</p>}
            </div>
          ))}
        </>
      )}
      {item.head && (
        <Button
          kind="link"
          pending={loading}
          disabled={loading}
          action={() => (patch ? setPatch(undefined) : void inspect())}
        >
          {patch ? '收起差异' : '查看变更差异'}
        </Button>
      )}
      {failure && (
        <p role="alert" className="error">
          {failure}
        </p>
      )}
      {patch && (
        <>
          <pre className="submission-patch" tabIndex={0} aria-label="投稿差异">
            {patch.text || '暂无文本差异'}
          </pre>
          {patch.truncated && <p>仅展示前 80,000 个字符，请在 GitHub 查看完整改动。</p>}
        </>
      )}
    </section>
  );
}
