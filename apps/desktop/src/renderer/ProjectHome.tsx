import { Icon } from './Icon';
import { CopyPrompt } from './ui';
import { useWorkbench } from './workbench';
import './project-home.css';

const workflows = [
  {
    title: '查团队经验',
    context: '开始一项任务时',
    icon: 'book',
    examples: [
      { label: '接着当前任务做', text: '先查一下团队 Wiki。打开相关条目，看看它的适用条件和我这次的情况是否一致，再继续刚才的任务。告诉我用了哪一步，附上原文的固定版本链接。' },
      { label: '先了解项目约定', text: '我准备提交第一个改动。帮我查团队 Wiki，看看这个项目对测试和提交有什么约定，给我原文链接。' },
    ],
    steps: [
      { title: '让 Codex 查经验', detail: '把查阅提示词发到当前任务会话。', to: '/knowledge?guide=lookup' },
      { title: '核对知识原文', detail: '用 Codex 的引用链接核对原文。', to: '/knowledge?guide=source' },
    ],
  },
  {
    title: '分享已验证的做法',
    context: '完成一次验证后',
    icon: 'drafts',
    examples: [
      { label: '把这次做法留给同事', text: '把刚才验证成功的做法写成一篇 SuperWiki 本地草稿。说清什么时候适用、具体怎么做、怎么确认成功。写好后把路径给我，我来预览分享。' },
      { label: '更正一条已有经验', text: '刚才的实测和 Wiki 里那条经验不一致。帮我把原文链接、出现差异的条件和验证结果整理成一篇更正草稿，给我预览。' },
    ],
    steps: [
      { title: '整理本次经验', detail: '让 Codex 把做法和结果写成草稿。', to: '/drafts?guide=prompt' },
      { title: '预览分享内容', detail: '选中草稿，核对后提交 PR。', to: '/drafts' },
      { title: '跟踪我的投稿', detail: '查看审阅意见和合并结果。', to: '/submissions' },
    ],
  },
  {
    title: '向团队求证',
    context: '现有经验不足时',
    icon: 'bounty',
    examples: [
      { label: '请同事帮忙求证', text: '这个问题在团队 Wiki 里还没找到答案。帮我拟一条团队提问，写清遇到了什么、已经查过哪些资料，以及希望同事提供什么证据。我确认后再发。' },
      { label: '查收分给我的问题', text: '帮我看看团队 Wiki 仓库里有哪些问题分给了我。列出每个问题的原讨论链接，以及对方希望我验证什么。' },
    ],
    steps: [
      { title: '查已有讨论', detail: '看看同事是否问过同一个问题。', to: '/bounties' },
      { title: '填写团队问题', detail: '写明查过的资料和还缺的证据。', to: '/bounties?compose=1' },
      { title: '验证团队回复', detail: '打开我发起的问题，核实后关闭。', to: '/bounties?filter=authored' },
    ],
  },
];

export function ProjectHome() {
  const { home, go } = useWorkbench();
  return (
    <div className="project-home">
      <header className="project-home-heading">
        <h1 tabIndex={-1}>项目主页</h1>
        <span><Icon name="git" />{home.project?.repo}</span>
      </header>
      {workflows.map(({ title, context, icon, steps, examples }) => (
        <section className="workflow" aria-label={title} key={title}>
          <header className="workflow-heading">
            <span className="workflow-icon"><Icon name={icon} /></span>
            <div>
              <p>{context}</p>
              <h2>{title}</h2>
            </div>
          </header>
          <ol className="workflow-steps">
            {steps.map((step, index) => (
              <li key={step.to}>
                <button type="button" onClick={() => go(step.to)}>
                  <span className="step-track" aria-hidden="true"><b>{index + 1}</b></span>
                  <strong>{step.title}<Icon name="right" /></strong>
                  <span className="step-detail">{step.detail}</span>
                </button>
              </li>
            ))}
          </ol>
          <details className="agent-examples">
            <summary>在 Agent 里怎么说</summary>
            <ul>
              {examples.map(({ label, text }) => (
                <li key={label}>
                  <div><strong>{label}</strong><p>{text}</p></div>
                  <CopyPrompt text={text} kind="secondary" />
                </li>
              ))}
            </ul>
          </details>
        </section>
      ))}
    </div>
  );
}
