import { useState } from 'react';
import { Icon } from './Icon';
import { labels } from './model';
import { CopyPrompt } from './ui';
import { useWorkbench } from './workbench';
import './project-home.css';

const workflows = [
  {
    title: '查团队经验',
    hint: '按关键词找做法',
    context: '先用任务里的关键词找文章，试用前核对原文里的条件和版本。',
    icon: 'book',
    steps: [
      { title: '按关键词查找经验', destination: labels.knowledge, to: '/knowledge?guide=lookup' },
      { title: '读原文，确认这次能不能用', destination: labels.knowledge + ' · 核对原文', to: '/knowledge?guide=source' },
    ],
    scenarios: [
      {
        title: '把经验用在手头的事上', action: '找相关经验', to: '/knowledge?guide=lookup',
        prompt: '用 SuperWiki 帮我找找同事有没有做过类似的事。如果我还没说要做什么，先问我。读过原文，确认这次也适用，再接着做。告诉我哪一步用上了，附上你读的那个版本的链接。',
      },
      {
        title: '第一次提交改动', action: '看项目约定', to: '/knowledge?guide=rules',
        prompt: '用 SuperWiki 帮我看看，这个项目提交改动前要跑哪些测试，提交时有什么要求？把原文链接发给我。',
      },
    ],
  },
  {
    title: '分享我的做法',
    hint: '记下这次管用的办法',
    context: '从刚做完的任务里整理一条经验，确认内容后提交给团队审阅。',
    icon: 'rename',
    steps: [
      { title: '复制提示词，让 Agent 整理草稿', destination: labels.drafts + ' · 整理经验提示词', to: '/drafts?guide=prompt' },
      { title: '选中草稿，预览后提交', destination: labels.drafts + ' · 草稿列表', to: '/drafts' },
      { title: '查看投稿的审阅进度', destination: labels.submissions, to: '/submissions' },
    ],
    scenarios: [
      {
        title: '记下这次管用的办法', action: '打开草稿', to: '/drafts',
        prompt: '用 SuperWiki 帮我把刚才试成功的办法写成本地草稿。写清什么时候能用、怎么做、我怎么知道它管用。做法或结果没说清楚，就先问我。写好后把草稿路径发给我。',
      },
      {
        title: '我试出来的和原文不一样', action: '打开原文', to: '/knowledge?guide=correction',
        prompt: '用 SuperWiki 帮我看看，刚才的结果为什么和原文不一样。缺原文或实测结果就先问我。如果确实要改，先写份本地草稿给我看。写清我是在什么情况下试的、结果怎样、原文哪一步需要改。附上这版原文的链接。',
      },
    ],
  },
  {
    title: '向同事提问',
    hint: '请同事帮忙验证',
    context: '已有讨论能解决问题，就直接用。还需要同事验证时，再发起提问。',
    icon: 'bounty',
    steps: [
      { title: '先搜一搜有没有人问过', destination: labels.bounties + ' · 全部', to: '/bounties' },
      { title: '没找到答案，就写下问题', destination: labels.bounties + ' · 提问表单', to: '/bounties?compose=1' },
      { title: '收到回复后，照着试一遍', destination: labels.bounties + ' · 我发起的', to: '/bounties?filter=authored' },
    ],
    scenarios: [
      {
        title: '请同事帮我试试', action: '写下我的问题', to: '/bounties?compose=1',
        prompt: '用 SuperWiki 帮我想想怎么问同事。如果还不知道我想问什么，先问我。把我遇到的事、查过的资料、想请同事怎么验证写成标题和正文，先给我看，等我确认再发。',
      },
      {
        title: '有哪些问题等我回答', action: '看分给我的问题', to: '/bounties?filter=assigned&state=open',
        prompt: '用 SuperWiki 帮我看看，这个项目的团队 Wiki 里，分给我的问题还有哪些没关闭？打开每条讨论，告诉我对方想让我验证什么，附上链接。没有就告诉我。',
      },
    ],
  },
];

function WorkflowDetail({ flow }: { flow: (typeof workflows)[number] }) {
  const { go } = useWorkbench();
  const [example, setExample] = useState(0);
  const scene = flow.scenarios[example];
  return (
    <div className="workflow-content">
      <div className="workflow-desktop">
        <h3>桌面操作步骤</h3>
        <p>{flow.context}</p>
        <ol className="workflow-steps" aria-label={flow.title + '的步骤'}>
          {flow.steps.map((step, index) => (
            <li key={step.to}>
              <button type="button" onClick={() => go(step.to)}>
                <span className="step-number" aria-hidden="true">{index + 1}</span>
                <span className="step-copy">
                  <strong>{step.title}</strong>
                  <small>转到{step.destination}</small>
                </span>
                <Icon name="right" />
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="workflow-prompts">
        <h3>在 Agent 中使用</h3>
        <p className="workflow-agent-hint">选一个场景，把提示词复制到当前项目的 Agent 对话里。</p>
        <select aria-label={flow.title + '的示例'} value={example} onChange={e => setExample(Number(e.target.value))}>
          {flow.scenarios.map((item, index) => <option key={item.title} value={index}>{item.title}</option>)}
        </select>
        <article aria-label={scene.title} key={scene.title}>
          <p>{scene.prompt}</p>
          <div className="scenario-actions">
            <CopyPrompt text={scene.prompt} kind="secondary" />
            <button type="button" className="link" onClick={() => go(scene.to)}>{scene.action}</button>
          </div>
        </article>
      </div>
    </div>
  );
}

export function ProjectHome() {
  const { home, go } = useWorkbench();
  const [active, setActive] = useState<string | null>(null);
  return (
    <div className="project-home">
      <header className="project-home-heading">
        <div className="home-intro">
          <span className="home-repo"><Icon name="git" />{home.project?.repo}</span>
          <h1 tabIndex={-1}>团队知识库</h1>
          <p>找同事验证过的做法，也把自己的经验留给团队。</p>
          <button type="button" className="primary browse-knowledge" onClick={() => go('/knowledge')}>
            浏览知识库<Icon name="right" />
          </button>
        </div>
        <div className="home-illustration" aria-hidden="true">
          <div className="home-sheet"><Icon name="book" /><i /><i /><i /></div>
        </div>
      </header>
      <h2 className="home-quick-title">快速开始</h2>
      <div className="home-workflows">
        {workflows.map(flow => {
          const open = active === flow.icon;
          const id = 'workflow-' + flow.icon;
          return (
            <div className="home-workflow" key={id}>
              <h3 className="workflow-heading">
                <button type="button" id={id} aria-label={flow.title} className="workflow-toggle" aria-expanded={open}
                  aria-describedby={id + '-hint'} aria-controls={id + '-detail'} onClick={() => setActive(open ? null : flow.icon)}>
                  <span className="workflow-icon"><Icon name={flow.icon} /></span>
                  <span className="workflow-caption">{flow.title}<small id={id + '-hint'}>{flow.hint}</small></span>
                  <span className="workflow-chevron"><Icon name="right" /></span>
                </button>
              </h3>
              <section id={id + '-detail'} aria-labelledby={id} hidden={!open} className="workflow-panel">
                <WorkflowDetail flow={flow} />
              </section>
            </div>
          );
        })}
      </div>
    </div>
  );
}
