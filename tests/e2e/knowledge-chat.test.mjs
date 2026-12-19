import { callAgentTool } from '../integration/fixtures/agent-tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
test('首页和 Agent 助手共用当前项目对话，支持追问、引用和切页后继续', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { temp } = fixture;
  const qaBin = path.join(temp, 'qa-bin');
  fixture.env.QA_RELEASE = path.join(temp, 'release-reply');
  await mkdir(qaBin);
  const codexScript = `#!/usr/bin/env node
const fs = require('node:fs');
for (const [flag, name] of [['--disable','hooks'],['--disable','plugins'],['--enable','skip_host_skill_discovery']]) {
  if (process.argv[process.argv.indexOf(name)-1] !== flag) throw Error('缺少隔离参数 ' + name);
}
const input = fs.readFileSync(0, 'utf8');
const {question,conversation,repo,projectId}=JSON.parse(input.trim().split('\\n').at(-1));
const output=process.argv[process.argv.indexOf('--output-last-message')+1];
const call=${callAgentTool};
(async()=>{
  let answer='',sources=[];
  if(question==='核对当前项目') {
    answer=repo+'/'+projectId;
    await call('propose_question',{title:'核对项目',body:answer});
  } else if(question==='等待停止测试'){await new Promise(resolve=>setTimeout(resolve,60000));}
  else if(question==='接着刚才的讨论') {
    if(!conversation.some(turn=>turn.question==='无依据的问题')) throw Error('首页提问缺少之前的对话');
    fs.writeFileSync(process.env.QA_RELEASE+'.started','1',{flag:'wx'});
    for(let i=0; !fs.existsSync(process.env.QA_RELEASE); i++){
      if(i>=600) throw Error('等待测试释放回答超时');
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    answer='已经接上之前的讨论。';
  } else if(question.includes('帮我向团队提问：')) {
    const reference=conversation.at(-1).answer;
    if(!reference.includes('/blob/')) throw Error('缺少原文');
    await call('propose_question',{title:'核实无依据的问题',body:'已查阅：'+reference});
  } else if(question.includes('我想问问同事')) answer='你希望团队核实什么？';
  else if(question.includes('预览刷新间隔')) {
    if(!conversation.at(-1).answer.includes('核实什么')) throw Error('缺少团队提问上下文');
    await call('propose_question',{title:'预览刷新间隔是多少？',body:'请核对当前预览环境的配置。'});
  } else if(question==='刚才提交的问题在哪里？') {
    const url=JSON.parse(conversation.at(-1).answer).submittedUrl;
    if(!url) throw Error('缺少已提交的 Issue 链接');
    answer='刚才提交的问题：'+url;
  } else if(question.includes('我想分享')) answer='你实际做了什么，观察到什么结果？';
  else if(question.includes('确认显示了新构建')) {
    if(!conversation.at(-1).answer.includes('实际做了什么'))throw Error('缺少经验上下文');
    await call('propose_share',{body:'# 预览缓存刷新\\n\\n清理预览缓存再重试，确认显示了新构建。'});
  } else if(question.includes('回滚条件')) {
    const current=await call('read_format',{});
    await call('propose_format',{original:current.body,body:current.body+'\\n写明回滚条件。\\n'});
  } else if(question.includes('整理验收页')) {
    const initial=await call('wiki_workspace',{});
    const added=await call('write_wiki_file',{revision:initial.revision,path:'storefront/initial.md',body:'# 验收记录'});
    const moved=await call('move_wiki_file',{revision:added.revision,path:'storefront/initial.md',destination:'storefront/acceptance.md'});
    const page=await call('read_working_file',{revision:moved.revision,path:'storefront/acceptance.md'});
    if(page.text!=='# 验收记录') throw Error('工作区内容未更新');
    await call('publish_wiki',{revision:moved.revision,title:'添加验收记录'});
    answer='已提交验收页。';
  } else if(question.includes('第九个条目')) {
    const page=await call('read_wiki',{path:'PROJECT.md',offset:'0'});
    const proposal=await call('propose_question',{title:'核对条目',body:page.url});
    await call('submit',{token:proposal.token});
    await call('comment_issue',{number:'2',body:'请提供版本。'});
    await call('set_issue_state',{number:'2',state:'closed'});
    answer='已核对原文并创建问题。';sources=[page.path];
  } else if(question==='换号后尝试操作团队问题') {
    for(const [name,args] of [
      ['create_issue',{title:'换号',body:'测试提问'}],
      ['comment_issue',{number:'1',body:'测试回复'}],
      ['set_issue_state',{number:'1',state:'closed'}],
      ['set_issue_state',{number:'2',state:'open'}],
    ]) {
      const failure=await call(name,args).then(()=>'',e=>e.message);
      if(!failure.includes('账号与项目成员不一致'))throw Error(name+' 未按预期拒绝：'+failure);
    }
    answer='当前账号与项目成员不一致，未修改团队问题。';
  } else if(question==='查看当前项目的团队问题') {
    const items=await call('search_issues',{query:''});
    if(items.map(i=>i.number).sort().join(',')!=='1,2')throw Error('问题列表的项目范围错误');
    const first=await call('read_issue',{number:'1'});
    if(first.number!==1)throw Error('当前项目问题不可读');
    const failure=await call('read_issue',{number:'3'}).then(()=>'',e=>e.message);
    if(!failure.includes('当前项目的团队提问'))throw Error('未拒绝多项目问题');
    answer='只读取了唯一属于当前项目的问题。';
  } else {
    if(question==='验证重试'){
      if(conversation.length) throw Error('新对话带入了旧上下文');
      const marker=require('node:path').join(__dirname,'retried');
      if(!fs.existsSync(marker)){fs.writeFileSync(marker,'1');process.exit(1);}
    }
    const search=await call('search_wiki',{query:question==='NimbusQuorum'?question:'',offset:'0'});
    const page=await call('read_wiki',{path:search.matches[0].path,offset:'0'});
    if(question!=='无依据的问题'){answer=Array(30).fill(page.text.slice(0,50)).join('\\n');sources=[page.path];}
    else if(!conversation.at(-1).answer)throw Error('缺少上一轮问答');
  }
  fs.writeFileSync(output,JSON.stringify({answer,sources}));
})().catch(e=>{console.error(e);process.exitCode=1;});`;
  if (process.platform === 'win32') {
    const entry = path.join(qaBin, 'node_modules/@openai/codex/bin');
    await mkdir(entry, { recursive: true });
    await writeFile(path.join(entry, 'codex.js'), codexScript);
    await writeFile(path.join(qaBin, 'codex.cmd'), '');
  } else {
    await writeFile(path.join(qaBin, 'codex'), codexScript, { mode: 0o755 });
  }
  fixture.env.PATH = qaBin + path.delimiter + fixture.env.PATH;
  const { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const homeHeading = page.getByRole('heading', { name: '团队知识库', level: 1 });
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      globalThis.desktopTestClipboard = text;
    };
  });
  const question = page.getByRole('textbox', { name: '给 Agent 的消息' });
  await page.getByRole('button', { name: '问 Agent 助手', exact: true }).click();
  await question.fill('项目约定是什么？');
  await question.press('Enter');
  const chatHeading = page.getByRole('heading', { name: 'Agent 助手', level: 1 });
  await chatHeading.waitFor();
  if (process.platform === 'darwin') {
    const dragArea = await page.locator('.mac-titlebar').boundingBox();
    assert.ok((await chatHeading.boundingBox()).y >= dragArea.y + dragArea.height);
  }
  const answer = page.locator('.chat-turn');
  const link = answer.getByRole('link').first();
  await link.waitFor();
  assert.equal(await answer.last().getAttribute('data-arrival'), 'reply');
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  assert.equal(
    await page.locator('.chat-scroll').evaluate((node) => node.scrollHeight > node.clientHeight),
    true,
  );
  assert.equal(await question.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight), true);
  assert.match(
    await link.getAttribute('href'),
    /^https:\/\/github\.com\/example\/team-wiki\/blob\/[a-f0-9]{40}\/storefront\//,
  );
  await button('跳到最新消息').click();
  await button('跳到最新消息').waitFor({ state: 'hidden' });
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  await button('复制回答和引用').click();
  await button('已复制回答和引用').waitFor();
  const copied = await app.evaluate(() => globalThis.desktopTestClipboard);
  assert.ok(copied.startsWith(await answer.locator('.chat-answer').textContent()));
  assert.ok(copied.includes(await link.getAttribute('href')));
  await t.test('项目 Skill 卡片只有一个标题，触发次数持续更新', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
    await page.waitForFunction(() => innerWidth === 1150);
    await button('设置').click();
    const skill = page.getByRole('region', { name: '项目 Skill' });
    const usage = skill.locator('.project-skill-usage');
    await skill.getByText('已安装', { exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '项目 Skill', exact: true }).count(), 1);
    const capabilities = skill.getByRole('listitem');
    assert.deepEqual(await capabilities.locator('strong').allTextContents(), [
      '查团队经验',
      '整理经验',
      '向团队提问',
    ]);
    for (const [index, expected] of [
      '在 SuperWiki 查看其他人有没有遇到过这个问题',
      '用 SuperWiki 把这部分经验分享出去',
      '用 SuperWiki 问问刚刚遇到的这个问题',
    ].entries()) {
      const row = capabilities.nth(index);
      const visiblePrompt = await row.locator('.project-skill-prompt > span').innerText();
      assert.equal(visiblePrompt, expected);
      const copy = row.getByRole('button', { name: '复制提示词' });
      assert.equal(await copy.locator('svg').count(), 1);
      await copy.press('Enter');
      await row.getByRole('button', { name: '已复制提示词' }).waitFor();
      assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), visiblePrompt);
    }
    await skill.getByText('.agents/skills/superwiki/', { exact: true }).waitFor();
    await usage.getByRole('status').getByText('0 次', { exact: true }).waitFor();
    assert.equal(await usage.getByRole('button').count(), 0);
    await fixture.callCli('wiki', 'sync');
    await fixture.callCli('wiki', 'sync', '--from-agent');
    await usage.getByRole('status').getByText('1 次', { exact: true }).waitFor({ timeout: 10_000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
    await page.waitForFunction(() => innerWidth === 760);
    await page.emulateMedia({ colorScheme: null });
    await page.getByRole('tab', { name: '本机', exact: true }).click();
    await page.getByLabel('外观', { exact: true }).selectOption('dark');
    await page.getByRole('tab', { name: '当前项目', exact: true }).click();

    await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    assert.equal(
      await usage.getByRole('status').evaluate((node) => {
        const [label, count] = node.children;
        return Math.abs(label.getBoundingClientRect().top - count.getBoundingClientRect().top) <= 2;
      }),
      true,
    );
    assert.equal(await skill.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    await page.getByRole('tab', { name: '本机', exact: true }).click();
    await page.getByLabel('外观', { exact: true }).selectOption('system');
    await page.getByRole('tab', { name: '当前项目', exact: true }).click();

    await page.waitForFunction(() => !document.querySelector('#desktop-appearance').disabled);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
    await button('Agent 助手').click();
    await link.waitFor();
  });
  await question.fill('无依据的问题');
  await button('发送消息').click();
  await answer.getByRole('button', { name: '向团队提问' }).click();
  await button('预览并提交 Issue').click();
  const dialog = page.getByRole('dialog', { name: '确认团队提问' });
  const draft = await dialog.getByTestId('agent-edit-preview').textContent();
  assert.match(draft, /核实无依据的问题/);
  assert.match(draft, /github\.com\/example\/team-wiki\/blob\//);
  await dialog.getByRole('button', { name: '返回对话' }).click();
  assert.equal(await answer.count(), 3);
  const scenarios = page.getByRole('group', { name: '常用场景' });
  const shortcuts = ['查知识库', '处理 PR', '整理经验', '向团队提问', '修改知识库格式'];
  assert.deepEqual(await scenarios.getByRole('button').allTextContents(), shortcuts);
  await scenarios.getByRole('button', { name: '查知识库' }).click();
  assert.equal(await question.inputValue(), '帮我查查知识库，提交代码前要做哪些检查？');
  await scenarios.getByRole('button', { name: '处理 PR' }).click();
  await page.keyboard.insertText('#42');
  const edited = await question.inputValue();
  assert.match(edited, /PR 链接或编号：#42$/);
  assert.equal(await answer.count(), 3);
  await scenarios.getByRole('button', { name: '查知识库' }).click();
  assert.equal(await question.inputValue(), '帮我查查知识库：' + edited);
  const unfinished = '我还想补充一个细节，';
  await question.fill(unfinished);
  const log = page.getByRole('log', { name: '当前对话' });
  const scrollTop = await log.evaluate((node) => {
    node.scrollTop = 100;
    return node.scrollTop;
  });
  assert.ok(scrollTop > 0);
  await button('知识库').click();
  const knowledgeHeading = page.getByRole('heading', { name: '知识库', level: 1, exact: true });
  await knowledgeHeading.waitFor();
  await button('Agent 助手').click();
  await chatHeading.waitFor();
  assert.equal(await question.inputValue(), unfinished);
  assert.equal(await answer.count(), 3);
  assert.equal(await page.locator('.chat-turn[data-arrival]').count(), 0);
  assert.equal(await log.evaluate((node) => node.scrollTop), scrollTop);

  await button('首页').click();
  await homeHeading.waitFor();
  await page.getByRole('button', { name: '问 Agent 助手', exact: true }).click();
  await question.fill('接着刚才的讨论');
  await question.press('Enter');
  await chatHeading.waitFor();
  await answer.last().getByText('正在处理…').waitFor();
  assert.equal(await answer.last().getAttribute('data-arrival'), 'question');
  assert.equal(await button('新对话').isDisabled(), true);
  await button('首页').click();
  await homeHeading.waitFor();
  await page.getByRole('button', { name: '问 Agent 助手', exact: true }).click();
  await question.fill('准备追问');
  assert.equal(await button('发送消息').isDisabled(), true);
  await writeFile(fixture.env.QA_RELEASE, '1');
  await page.waitForFunction(() => !document.querySelector('button[aria-label="发送消息"]').disabled);
  await button('Agent 助手').click();
  await answer.last().getByText('已经接上之前的讨论。').waitFor();
  assert.equal(await answer.count(), 4);
  assert.equal(await question.inputValue(), '准备追问');
  await button('新对话').click();
  await page.getByText('这次想解决什么问题？').waitFor();
  assert.equal(await question.inputValue(), '准备追问');
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  assert.equal(await answer.count(), 0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
  await page.waitForFunction(() => innerWidth === 760);
  assert.ok(
    await page.locator('.sidebar-navigation').evaluate((el) => el.scrollWidth === el.clientWidth),
    '窄屏选中 Agent 助手时，侧栏不应出现横向滚动条',
  );
  const more = scenarios.getByRole('button', { name: '更多' });
  await more.waitFor();
  assert.deepEqual(await scenarios.getByRole('button').allTextContents(), [
    '查知识库',
    '整理经验',
    '向团队提问',
    '更多',
  ]);
  await more.click();
  await scenarios.getByRole('button', { name: '修改知识库格式' }).click();
  assert.equal(await question.inputValue(), '我想修改知识库的写作规则：准备追问');
  assert.ok(await question.evaluate((node) => node === document.activeElement));
  assert.equal(await answer.count(), 0);
  await scenarios.getByRole('button', { name: '查知识库' }).click();
  assert.equal(await question.inputValue(), '帮我查查知识库：准备追问');
  assert.equal(await question.evaluate((node) => document.activeElement === node), true);
  await question.press('Shift+Enter');
  assert.ok((await question.inputValue()).includes('\n'));
  assert.equal(await answer.count(), 0);
  await question.fill('甲'.repeat(2005));
  assert.equal((await question.inputValue()).length, 2005);
  assert.equal(await button('发送消息').isDisabled(), true);
  await page.getByText(/超出 5 个字符/).waitFor();
  await question.fill('验证重试');
  await question.press('Enter');
  await button('重试').click();
  await answer.getByRole('link').first().waitFor();
  assert.equal(await answer.count(), 1);
  assert.equal(await question.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight), true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
  const archive = path.join(temp, 'archived');
  const relativePath = 'storefront/members/mei/nimbus-quorum.md';
  await fixture.git('clone', '-q', fixture.gitdir, archive);
  await mkdir(path.dirname(path.join(archive, relativePath)), { recursive: true });
  await writeFile(
    path.join(archive, relativePath),
    '# NimbusQuorum\nNimbusQuorum 的验收记录。\n\n来源：Codex 会话 `demo`，会话证据更新时间 `2026-12-01T00:00:00.000Z`。\n',
  );
  await fixture.git('-C', archive, 'add', relativePath);
  await fixture.git(
    '-C',
    archive,
    '-c',
    'user.name=Demo',
    '-c',
    'user.email=demo@example.invalid',
    'commit',
    '-qm',
    '归档成员经验',
  );
  await fixture.git('-C', archive, 'push', 'origin', 'HEAD:main');
  const commit = (await fixture.git('-C', archive, 'rev-parse', 'HEAD')).stdout.trim();
  await question.fill('NimbusQuorum');
  await question.press('Enter');
  const evidence = page
    .locator('.chat-turn')
    .last()
    .getByRole('link', { name: /mei.*2026-12-01.*NimbusQuorum/ });
  await evidence.waitFor();
  assert.equal(
    await evidence.getAttribute('href'),
    'https://github.com/' + fixture.repo + '/blob/' + commit + '/' + relativePath,
  );
  await button('首页').click();
  await homeHeading.waitFor();
  await button('Agent 助手').click();
  const github = async () => JSON.parse(await readFile(fixture.env.GH_STATE, 'utf8'));

  await t.test('常用场景通过对话起草团队问题，确认后创建 Issue', async () => {
    await scenarios.getByRole('button', { name: '向团队提问' }).click();
    assert.match(await question.inputValue(), /我想问问同事/);
    assert.equal(await question.evaluate((node) => document.activeElement === node), true);
    await question.press('Enter');
    await page.getByText('你希望团队核实什么？', { exact: true }).waitFor();
    await question.fill('预览刷新间隔是多少？我想核对当前预览环境的配置。');
    await question.press('Enter');
    await button('预览并提交 Issue').click();
    const preview = page.getByRole('dialog', { name: '确认团队提问' });
    await preview.getByText(fixture.repo + ' / storefront', { exact: true }).waitFor();
    assert.match(await preview.getByTestId('agent-edit-preview').textContent(), /预览刷新间隔是多少？/);
    const initial = await github();
    assert.deepEqual(initial.issues ?? [], []);
    await writeFile(fixture.env.GH_STATE, JSON.stringify({ ...initial, login: 'another' }));
    await preview.getByRole('button', { name: '确认提交 Issue' }).click();
    await preview.getByRole('alert').filter({ hasText: '账号与项目成员不一致' }).waitFor();
    assert.deepEqual((await github()).issues ?? [], []);
    await writeFile(fixture.env.GH_STATE, JSON.stringify(initial));
    await preview.getByRole('button', { name: '确认提交 Issue' }).click();
    await button('查看已提交的 Issue').waitFor();
    await button('知识库').click();
    await knowledgeHeading.waitFor();
    await button('Agent 助手').click();
    assert.equal(
      await button('查看已提交的 Issue').getAttribute('data-value'),
      'https://github.com/' + fixture.repo + '/issues/1',
    );
    const [issue] = (await github()).issues;
    assert.equal(issue.title, '[团队提问] 预览刷新间隔是多少？');
    assert.match(issue.body, /^请核对当前预览环境的配置。\n\n<!-- superwiki:chat [a-f0-9]{64} -->$/);
    assert.deepEqual(issue.labels, [{ name: 'bounty' }, { name: 'project:storefront' }]);
    await question.fill('刚才提交的问题在哪里？');
    await question.press('Enter');
    await answer
      .last()
      .getByText('刚才提交的问题：https://github.com/' + fixture.repo + '/issues/1')
      .waitFor();
  });

  await t.test('口述经验后，Agent 在对话内整理并提交分享 PR', async () => {
    await scenarios.getByRole('button', { name: '整理经验' }).click();
    assert.match(await question.inputValue(), /我想分享一个试过管用的做法/);
    await question.press('Enter');
    await page.getByText('你实际做了什么，观察到什么结果？').waitFor();
    await question.fill('当时我清理预览缓存再重试，确认显示了新构建。');
    await question.press('Enter');
    await button('预览并提交 PR').click();
    const preview = page.getByRole('dialog', { name: '确认分享草稿' });
    await preview.getByText(fixture.repo + ' / storefront', { exact: true }).waitFor();
    const article = preview.getByRole('article', { name: '草稿预览' });
    await article.getByRole('heading', { name: '预览缓存刷新' }).waitFor();
    assert.match(await article.innerText(), /确认显示了新构建/);
    assert.deepEqual(await page.evaluate(async () => (await window.superwiki.draftListing()).drafts), []);
    assert.deepEqual((await github()).pulls, {});
    await preview.getByRole('button', { name: '确认提交 PR' }).click();
    assert.equal(
      await button('查看已提交的 PR').getAttribute('data-value'),
      'https://github.com/' + fixture.repo + '/pull/1',
    );
    assert.match(Object.values((await github()).pulls)[0].title, /预览缓存刷新/);
    await chatHeading.waitFor();
  });

  await t.test('在对话里提出格式修改，检查差异后提交只改格式文件的 PR', async () => {
    await question.fill('帮我修改知识库格式规范，故障处理条目要写明回滚条件。');
    await question.press('Enter');
    await button('预览并提交 PR').click();
    const preview = page.getByRole('dialog', { name: '确认修改知识库格式' });
    await preview.getByText('format.md', { exact: true }).waitFor();
    assert.match(await preview.getByTestId('agent-edit-preview').textContent(), /^\+写明回滚条件。$/m);
    assert.equal(Object.keys((await github()).pulls).length, 1);
    await preview.getByRole('button', { name: '确认提交 PR' }).click();
    await page
      .getByRole('button', { name: '查看已提交的 PR' })
      .and(page.locator('button[data-value$="/pull/2"]'))
      .waitFor();
    const branch = Object.values((await github()).pulls).find((pr) => pr.number === 2).headRefName;
    const { stdout } = await fixture.git('--git-dir', fixture.gitdir, 'diff', '--name-only', 'main', branch);
    assert.equal(stdout.trim(), 'format.md');
  });
  await t.test('复合请求可由 Agent 当轮查阅和直接创建 Issue', async () => {
    await writeFile(fixture.env.GH_STATE, JSON.stringify({ ...(await github()), loseIssueResponse: true }));
    await question.fill('查第九个条目的依据，直接向同事核实，回复后关闭。');
    await question.press('Enter');
    await page.getByText('已核对原文并创建问题。').waitFor();
    const issues = (await github()).issues;
    assert.equal(issues.length, 2);
    assert.match(issues.at(-1).body, /\/blob\//);
    assert.equal(issues.at(-1).state, 'CLOSED');
    assert.equal(issues.at(-1).comments.length, 1);
    assert.equal(await answer.last().getByRole('button', { name: '预览并提交 Issue' }).count(), 0);
  });
  await t.test('换号后 Agent 不能创建、回复、关闭或重开原项目的团队问题', async () => {
    const initial = await github();
    await writeFile(fixture.env.GH_STATE, JSON.stringify({ ...initial, login: 'another' }));
    try {
      await question.fill('换号后尝试操作团队问题');
      await question.press('Enter');
      await page.getByText('当前账号与项目成员不一致，未修改团队问题。').waitFor();
      assert.deepEqual((await github()).issues, initial.issues);
    } finally {
      await writeFile(fixture.env.GH_STATE, JSON.stringify(initial));
    }
  });
  await t.test('Agent 搜索和按编号查看均排除多项目标签的问题', async () => {
    const initial = await github();
    const first = initial.issues[0];
    const ambiguous = { ...first, number: 3, labels: [...first.labels, { name: 'project:other' }] };
    await writeFile(
      fixture.env.GH_STATE,
      JSON.stringify({ ...initial, issues: [...initial.issues, ambiguous] }),
    );
    try {
      await question.fill('查看当前项目的团队问题');
      await question.press('Enter');
      await page.getByText('只读取了唯一属于当前项目的问题。').waitFor();
    } finally {
      await writeFile(fixture.env.GH_STATE, JSON.stringify(initial));
    }
  });
  await t.test('对话直接编辑、移动 Wiki 文件并提交实际的 Git 树', async () => {
    await question.fill('整理验收页并直接提交 PR');
    await question.press('Enter');
    await page.getByText('已提交验收页。').waitFor();
    const published = Object.values((await github()).pulls).find((pr) => pr.title === '添加验收记录');
    assert.ok(published);
    const { stdout } = await fixture.git(
      '--git-dir',
      fixture.gitdir,
      'show',
      published.headRefName + ':storefront/acceptance.md',
    );
    assert.equal(stdout.trim(), '# 验收记录');
    const diff = await fixture.git(
      '--git-dir',
      fixture.gitdir,
      'diff',
      '--name-only',
      'main',
      published.headRefName,
    );
    assert.equal(diff.stdout.trim(), 'storefront/acceptance.md');
  });
  await question.fill('等待停止测试');
  await question.press('Enter');
  await button('停止本轮').click();
  await page.getByText(/已停止本轮处理/).waitFor();
  await button('新对话').click();
  await button('恢复上段对话').click();
  await page.getByText(/已停止本轮处理/).waitFor();
  await page.reload();
  await homeHeading.waitFor();
  await button('Agent 助手').click();
  await page.getByText('这次想解决什么问题？').waitFor();
  assert.equal(await answer.count(), 0);
  await t.test('离线问答在原回复中提示本地副本，恢复同步后新回答不沿用提示', async () => {
    const offline = fixture.gitdir + '.offline';
    await rename(fixture.gitdir, offline);
    try {
      await question.fill('离线查阅项目规则');
      await question.press('Enter');
      await answer
        .last()
        .getByText(/本次同步失败，回答参考的是上次同步的本地副本/)
        .waitFor();
      await answer.last().getByRole('link').first().waitFor();
    } finally {
      await rename(offline, fixture.gitdir);
    }
    await question.fill('恢复后查阅项目规则');
    await question.press('Enter');
    await answer.nth(1).getByRole('link').first().waitFor();
    assert.doesNotMatch(await answer.nth(1).innerText(), /本次同步失败/);
  });
  await t.test('同一 Wiki 切换项目和检出后重新读取上下文，不能提交旧提案', async () => {
    const inspect = () => page.evaluate(() => window.superwiki.agentTurn('context', '核对当前项目', []));
    let previous = await inspect();
    assert.equal(previous.answer, fixture.repo + '/storefront');
    assert.deepEqual(await inspect(), previous);
    await assert.rejects(
      page.evaluate(() => window.superwiki.agentTurn('context', '另一个问题', [])),
      /消息标识已用于另一个问题/,
    );
    await fixture.callCli('wiki', 'add-project', fixture.repo, '--project-id', 'inventory');
    const dirs = ['inventory-a', 'inventory-b'].map((name) => path.join(temp, name));
    for (const dir of dirs) {
      await fixture.git('init', '-q', dir);
      await page.evaluate(({ dir, repo }) => window.superwiki.join(dir, repo, 'inventory'), {
        dir,
        repo: fixture.repo,
      });
      await page.reload();
      await homeHeading.waitFor();
      await assert.rejects(
        page.evaluate((token) => window.superwiki.publishAgentEdit(token), previous.proposals[0].token),
        /预览已过期/,
      );
      previous = await inspect();
      assert.equal(previous.answer, fixture.repo + '/inventory');
      assert.equal(previous.proposals[0].projectId, 'inventory');
    }
    await page.evaluate(() => window.superwiki.removeProject());
    await page.reload();
    await homeHeading.waitFor();
    const active = (await page.evaluate(() => window.superwiki.home())).project;
    assert.equal(active.projectId, 'inventory');
    assert.equal(active.dir, dirs[0]);
  });
});
