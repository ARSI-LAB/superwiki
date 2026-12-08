import { useRef, useState } from 'react';
import { HomeQuestion } from './HomeQuestion';
import { Icon } from './Icon';
import { CopyPrompt } from './ui';
import { useWorkbench } from './workbench';
import './project-home.css';

const workflows = [
  {
    title: '查团队经验',
    hint: '按关键词找做法',
    icon: 'book',
    steps: ['用任务关键词搜索知识库', '阅读原文，核对适用条件和版本'],
    action: '查看知识库',
    to: '/knowledge',
    agentHint: '复制到当前任务的 Agent 对话里。',
    prompt:
      '用 SuperWiki 帮我查查团队有没有做过类似的事。读原文，说明哪些做法适用于当前任务，并附上对应版本的链接。如果任务还不清楚，先问我。',
  },
  {
    title: '分享我的做法',
    hint: '记下这次管用的办法',
    icon: 'rename',
    steps: [
      '把刚验证过的做法整理成一条经验',
      '在「待分享」中刷新，预览这条经验',
      '确认分享后，在「我的分享」查看进度',
    ],
    action: '打开待分享',
    to: '/drafts',
    agentHint: '复制到刚刚验证过这个做法的 Agent 对话里。',
    prompt:
      '用 SuperWiki 把刚验证的做法写成待分享草稿，说明适用条件、步骤和实测结果。告诉我草稿标题，我会在「待分享」预览并提交。',
  },
  {
    title: '向同事提问',
    hint: '请同事帮忙验证',
    icon: 'bounty',
    steps: [
      '在「团队问答」中查找已有讨论',
      '如果问题还没解决，写明想请同事验证什么',
      '收到回复后，在自己的环境里验证',
    ],
    action: '打开团队问答',
    to: '/bounties',
    agentHint: '复制到遇到这个问题的 Agent 对话里。',
    prompt:
      '用 SuperWiki 帮我把遇到的问题整理成给同事的提问。请结合已有讨论，选择回复相关 Issue 或创建团队提问，发来讨论链接。',
  },
];

function WorkflowDetail({ flow }: { flow: (typeof workflows)[number] }) {
  const { go } = useWorkbench();
  return (
    <div className="workflow-content">
      <div className="workflow-desktop">
        <h3>桌面操作步骤</h3>
        <ol className="workflow-steps" aria-label={flow.title + '的步骤'}>
          {flow.steps.map((step, index) => (
            <li key={step}>
              <span className="step-number" aria-hidden="true">
                {index + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
        <button type="button" className="primary" onClick={() => go(flow.to)}>
          {flow.action}
          <Icon name="right" />
        </button>
      </div>
      <div className="workflow-prompts">
        <h3>复制到你的编程助手</h3>
        <p className="workflow-agent-hint">{flow.agentHint}</p>
        <blockquote>{flow.prompt}</blockquote>
        <CopyPrompt text={flow.prompt} kind="secondary" />
      </div>
    </div>
  );
}

export function ProjectHome() {
  const { home } = useWorkbench();
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className="project-home">
      <header className="project-home-heading">
        <div className="home-intro">
          <span className="home-repo">
            <Icon name="git" />
            {home.project?.repo} / {home.team?.title}
          </span>
          <h1 tabIndex={-1}>团队知识库</h1>
          <p>找同事验证过的做法，也把自己的经验留给团队。</p>
        </div>
        <div className="home-illustration" aria-hidden="true">
          <div className="home-sheet">
            <Icon name="book" />
            <i />
            <i />
            <i />
          </div>
        </div>
      </header>
      <button
        type="button"
        className="compact-ask link"
        onClick={() => document.querySelector<HTMLTextAreaElement>('.home-question textarea')?.focus()}
      >
        问项目助手
      </button>
      <h2 className="home-quick-title">快速开始</h2>
      <div className="home-workflows">
        <div className="workflow-tabs" role="tablist" aria-label="快速开始">
          {workflows.map((flow, index) => {
            const id = 'workflow-' + flow.icon;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                id={id}
                className="workflow-toggle"
                ref={(node) => {
                  tabs.current[index] = node;
                }}
                aria-label={flow.title}
                aria-describedby={id + '-hint'}
                aria-controls={id + '-detail'}
                aria-selected={active === index}
                tabIndex={active === index ? 0 : -1}
                onClick={() => setActive(index)}
                onKeyDown={(event) => {
                  const last = workflows.length - 1;
                  let next;
                  switch (event.key) {
                    case 'ArrowRight':
                      next = (index + 1) % workflows.length;
                      break;
                    case 'ArrowLeft':
                      next = (index + last) % workflows.length;
                      break;
                    case 'Home':
                      next = 0;
                      break;
                    case 'End':
                      next = last;
                      break;
                    default:
                      return;
                  }
                  event.preventDefault();
                  setActive(next);
                  tabs.current[next]?.focus();
                }}
              >
                <span className="workflow-icon">
                  <Icon name={flow.icon} />
                </span>
                <span className="workflow-caption">
                  {flow.title}
                  <small id={id + '-hint'}>{flow.hint}</small>
                </span>
              </button>
            );
          })}
        </div>
        <div className="workflow-panels">
          {workflows.map((flow, index) => (
            <section
              key={flow.icon}
              role="tabpanel"
              id={'workflow-' + flow.icon + '-detail'}
              aria-labelledby={'workflow-' + flow.icon}
              aria-hidden={active !== index}
              inert={active !== index}
            >
              <WorkflowDetail flow={flow} />
            </section>
          ))}
        </div>
      </div>
      <HomeQuestion key={home.project?.dir} />
    </div>
  );
}
