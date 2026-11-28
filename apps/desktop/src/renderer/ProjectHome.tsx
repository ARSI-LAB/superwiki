import { Icon } from './Icon';
import { CopyPrompt } from './ui';
import { useWorkbench } from './workbench';
import './project-home.css';

const skillInstruction = '先按当前项目的 SuperWiki Skill（.agents/skills/superwiki/SKILL.md）操作。';

const workflows = [
  {
    title: '查团队经验',
    context: '开始一项任务时',
    icon: 'book',
    scenarios: [
      {
        title: '接着当前任务做', action: '查阅团队经验', to: '/knowledge?guide=lookup',
        prompt: '帮我查团队经验，接着做当前任务。如果我还没说要做什么，先问我，等我答复。任务明确后，读相关条目、核对适用条件，再继续做。告诉我用到了哪一步，附上固定版本链接。',
      },
      {
        title: '先了解项目约定', action: '阅读项目约定', to: '/knowledge?guide=rules',
        prompt: '我准备提交第一个改动。帮我查团队 Wiki，看看这个项目对测试和提交有什么约定，给我原文链接。',
      },
    ],
  },
  {
    title: '分享已验证的做法',
    context: '完成一次验证后',
    icon: 'drafts',
    scenarios: [
      {
        title: '把这次做法留给同事', action: '预览分享草稿', to: '/drafts',
        prompt: '请把我在这段对话里已经验证成功的做法写成本地草稿，记录适用条件、步骤和实际结果，给我路径预览。如果我还没给出做法或验证结果，先问我，等我补充。',
      },
      {
        title: '更正一条已有经验', action: '核对要更正的原文', to: '/knowledge?guide=correction',
        prompt: '请对照我在这段对话里提到的 Wiki 条目和实测结果。如果缺了其中一项，先问我，等我补充。核实是步骤或适用条件有误后，再把原文的固定版本链接、差异条件和证据写成本地更正草稿，给我预览。',
      },
    ],
  },
  {
    title: '向团队求证',
    context: '现有经验不足时',
    icon: 'bounty',
    scenarios: [
      {
        title: '请同事帮忙求证', action: '填写团队问题', to: '/bounties?compose=1',
        prompt: '帮我拟一条团队提问。如果这段对话里还没有具体问题，先问我想求证什么，等我答复。问题明确后，在这里给我标题和正文，写清遇到的情况、已查资料和还缺的证据。我确认后再发。',
      },
      {
        title: '查收分给我的问题', action: '查看开放分派', to: '/bounties?filter=assigned&state=open',
        prompt: '查一下当前项目绑定的团队 Wiki 仓库，只列仍然开放、分给我这个 GitHub 账号的问题。逐条打开讨论，给我链接和需要验证的事。如果没有，告诉我当前没有待办。',
      },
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
        <p>选一个场景在桌面开始，或复制提示词到当前项目的 Codex 会话。</p>
      </header>
      <div className="home-workflows">
        {workflows.map(({ title, icon, context, scenarios }) => (
          <section className="home-workflow" key={title} aria-label={title}>
            <header>
              <Icon name={icon} />
              <div><small>{context}</small><h2>{title}</h2></div>
            </header>
            <div className="home-scenarios">
              {scenarios.map(scene => {
                const prompt = skillInstruction + scene.prompt;
                return (
                  <article className="home-scenario" key={scene.title} aria-label={scene.title}>
                    <h3>{scene.title}</h3>
                    <p>{prompt}</p>
                    <div className="scenario-actions">
                      <button className="scenario-open" type="button" onClick={() => go(scene.to)}>
                        {scene.action}<Icon name="right" />
                      </button>
                      <CopyPrompt text={prompt} kind="secondary" />
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
