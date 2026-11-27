import MarkdownIt from 'markdown-it';
import type { DesktopApi, WorkspaceHistory, ProjectInfo } from '../shared.js';

const api = window.superwiki;
const root = document.querySelector<HTMLElement>('#app')!;
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i]?.content || '');
// The workbench owns the page heading. Nested Markdown keeps its heading hierarchy.
for (const type of ['heading_open', 'heading_close']) {
  md.renderer.rules[type] = (tokens, i, options, _env, renderer) => {
    const token = tokens[i]!;
    token.tag = 'h' + Math.min(6, Number(token.tag.slice(1)) + 1);
    return renderer.renderToken(tokens, i, options);
  };
}
const esc = (s: unknown) => md.utils.escapeHtml(String(s ?? ''));
const drawings: Record<string, string> = {
  brand: '<path d="M3 5.5 7 7l4 8 2-5 3 2 5-8M3 11.5l5.5 9 2.5-5m2-5 3.5 7 4.5-8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  back: '<path d="m14 5-7 7 7 7"/>',
  book: '<path d="M12 6v14m0-14C9 4 5 4 3 5v13c3-1 6-1 9 2 3-3 6-3 9-2V5c-2-1-6-1-9 1z"/>',
  drafts: '<path d="M4 13h5l1 3h4l1-3h5m-16 0 3-8h10l3 8v6H4z"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  admin: '<path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  create: '<rect x="4" y="3" width="15" height="18" rx="2"/><path d="M8 3v18m3-9h5m-2.5-2.5v5"/>',
  join: '<path d="M10 5h9v14h-9M3 12h11m-4-4 4 4-4 4"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-1 7m1-13v6h-6"/>',
  external: '<path d="M14 4h6v6m0-6-9 9m-1-7H5v14h14v-5"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V4H4v13h4"/>'
};
const icon = (key: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${drawings[key] || ''}</svg>`;
const mark = `<span class="mark">${icon('brand')}</span>`;
const btn = (action: string, label: string, cls = 'secondary', value = '', sym = '') =>
  `<button type="button" class="${cls}" data-act="${esc(action)}" data-value="${esc(value)}">${sym ? icon(sym) : ''}${esc(label)}</button>`;
const when = (t?: string | null) =>
  t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '尚无记录';
const base = (dir: string) => dir.split(/[/\\]/).filter(Boolean).at(-1) || dir;
const empty = (title: string, hint: string) =>
  `<div class="empty"><h2>${esc(title)}</h2><p>${esc(hint)}</p></div>`;
const labels: Record<string, string> = {
  drafts: '草稿箱',
  knowledge: '团队知识',
  activity: '活动',
  admin: '管理员'
};
const states: Record<string, string> = {
  submitted: '已提交',
  processing: '整理中',
  review: '待维护者审阅',
  merged: '已合并',
  closed: '已关闭',
  assigned: '已分派',
  answered: '已回答',
  clarification: '等待补充',
  related: '已关联',
  reviewed: '已复核',
  maintainer: '待维护者处理',
  open: '已开启',
  unknown: '状态未知',
  organized: '已整理'
};
type View = 'welcome' | 'create' | 'join' | 'drafts' | 'knowledge' | 'activity' | 'admin';
let home: WorkspaceHistory;
let project: ProjectInfo | null = null;
let view: View = 'welcome';
let team = '';
let selected = '';
let query = '';
let activeArticle = '';
let activities: Awaited<ReturnType<DesktopApi['activity']>>['items'] = [];
let drafts: Awaited<ReturnType<DesktopApi['drafts']>> = [];
let knowledge: Awaited<ReturnType<DesktopApi['knowledge']>> | null = null;
let saved = '';
let dirtyFile = '';
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saves = Promise.resolve();
let busy = false;
let notifyTimer: ReturnType<typeof setTimeout> | undefined;
function report(message: unknown, error = false) {
  const notice = document.querySelector<HTMLElement>('#notice')!;
  const text = (message instanceof Error ? message.message : String(message)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  );
  const modalMessage = document.querySelector<HTMLElement>('dialog[open] .message');
  if (modalMessage && error) {
    modalMessage.textContent = text;
    return;
  }
  notice.textContent = text;
  notice.dataset.error = String(error);
  notice.hidden = false;
  clearTimeout(notifyTimer);
  if (!error) notifyTimer = setTimeout(() => (notice.hidden = true), 4200);
}
function closeModal() {
  document.querySelector<HTMLDialogElement>('dialog')?.close();
  document.querySelector('dialog')?.remove();
}
function modal(title: string, body: string) {
  closeModal();
  const el = document.createElement('dialog');
  el.setAttribute('aria-labelledby', 'modal-heading');
  el.innerHTML = `<div class="modal"><h2 id="modal-heading">${esc(title)}</h2>${body}<div class="message error" role="alert"></div></div>`;
  el.addEventListener('close', () => el.remove());
  document.body.append(el);
  el.showModal();
}
function switcher() {
  const projects = home.projects
    .map(
      (p) =>
        `<button type="button" class="row-action" data-act="select" data-value="${esc(p.dir)}"><span><strong>${esc(base(p.dir))}</strong><small>${esc(p.dir)}</small></span>${icon('right')}</button>`
    )
    .join('');
  const teams = home.teams
    .filter((t) => !home.projects.some((p) => p.repo === t.repo))
    .map((t) => btn('team', t.repo, 'row-action', t.repo))
    .join('');
  modal(
    '切换项目',
    `${projects}${teams}<div class="actions">${btn('create-form', '创建团队知识库', 'link')}${btn('join-form', '加入已有知识库', 'link')}</div><div class="actions end">${btn('close', '关闭')}</div>`
  );
}
function shell(body: string) {
  const entry = (v: string, name: string, sym: string) =>
    `<button type="button" class="nav-item" data-act="nav" data-value="${v}" ${view === v ? 'aria-current="page"' : ''}>${icon(sym)}${name}</button>`;
  const nav = project
    ? [
        ['knowledge', '团队知识', 'book'],
        ['drafts', '草稿箱', 'drafts'],
        ['activity', '活动', 'activity']
      ]
        .map((a) => entry(a[0], a[1], a[2]))
        .join('')
    : '';
  root.innerHTML = `<div class="shell">
      <aside>
      <div class="chrome"></div>
      <div class="brand">${mark}SuperWiki</div>
      <button type="button" class="project-switch" data-act="switch" aria-label="切换项目">${icon('folder')}<span><strong>${esc(project ? base(project.projectDir) : '团队知识库')}</strong><small>${esc(team)}</small></span>${icon('down')}</button>
      <nav aria-label="项目">${nav}</nav>
      <nav class="admin-nav" aria-label="管理">${entry('admin', '管理员', 'admin')}</nav></aside>
      <main class="pane">
      <div class="chrome"></div>
      <div class="page">${body}</div></main></div>`;
}
const heading = (title: string, desc: string, action = '') =>
  `<header class="heading"><div><h1>${esc(title)}</h1>${desc ? `<p>${esc(desc)}</p>` : ''}</div>${action}</header>`;
function welcome() {
  view = 'welcome';
  const choice = (a: string, s: string, t: string, h: string) =>
    `<button class="choice" data-act="${a}">${icon(s)}<span><strong>${t}</strong><small>${h}</small></span>${icon('right')}</button>`;
  root.innerHTML = `<main class="welcome"><div class="chrome"></div><div class="welcome-inner">${mark}<h1>SuperWiki</h1><p>将代码项目连接到团队共享的知识库。</p><div class="choices">${choice('create-form', 'create', '创建团队知识库', '为团队准备 GitHub 仓库和接入说明')}${choice('join-form', 'join', '加入已有知识库', '将本地项目连接到团队仓库')}</div></div></main>`;
}
async function form(v: 'create' | 'join', existing = false) {
  closeModal();
  view = v;
  const creating = v === 'create',
    title = creating ? '创建团队知识库' : '加入已有知识库';
  const body =
    creating && !existing
      ? `<label>GitHub 账号或组织<input required name="owner" autocomplete="off" placeholder="owner"></label>
      <label>仓库名称<input required name="name" autocomplete="off" placeholder="team-wiki"></label>
      <label>仓库可见性<select name="visibility"><option value="private">私有</option><option value="public">公开</option></select></label>`
      : `<label>团队知识库地址<input required name="repo" autocomplete="off" placeholder="https://github.com/owner/team-wiki" value="${creating ? '' : esc(team)}"></label>`;
  root.innerHTML = `<main class="welcome">
      <div class="chrome"></div>
      <div class="form-page">${btn('back', '返回', 'link', '', 'back')}<h1>${title}</h1>
      <form data-form="${creating ? (existing ? 'init' : 'create') : 'join'}">${body}${
        creating
          ? ''
          : `<label>本地代码项目<span class="field-row">
      <input required name="dir" aria-label="本地代码项目" placeholder="/path/to/project">${btn('choose-dir', '选择目录')}</span></label>`
      }<div class="actions">
      <button class="primary" type="submit">${creating ? (existing ? '初始化仓库' : '创建并初始化') : '加入并同步'}</button>${creating ? btn(existing ? 'create-form' : 'init-form', existing ? '新建 GitHub 仓库' : '使用已有空仓库', 'link') : ''}</div>
      <div class="error" role="alert"></div></form></div></main>`;
  const owner = document.querySelector<HTMLInputElement>('input[name=owner]');
  if (owner) {
    try {
      const login = await api.login();
      if (owner.isConnected && !owner.value) owner.value = login;
    } catch (err) {
      report(err, true);
    }
  }
}
async function openProject() {
  home = await api.home();
  project = await api.project();
  team = project.repo;
  drafts = await api.drafts();
  selected = '';
  query = '';
  activeArticle = '';
  await navigate(drafts.length ? 'drafts' : 'knowledge');
}
const statusLabel = (key: string) => states[key] || key;
async function navigate(v: View) {
  closeModal();
  dirtyFile = '';
  clearTimeout(saveTimer);
  view = v;
  if (v === 'welcome') return welcome();
  if (v === 'create' || v === 'join') return form(v);
  if (v === 'admin') {
    const status = await api.status(team);
    const recent = status.recent
      .map(
        (r) =>
          `<button type="button" class="row-action" data-act="external" data-value="${esc(r.url)}"><span><strong>#${esc(r.number)}　${esc(statusLabel(r.status))}</strong><small>${esc(r.summary)}</small></span>${icon('external')}</button>`
      )
      .join('');
    shell(`${heading('管理员', team, btn('nav', '刷新', 'secondary', 'admin', 'refresh'))}<section class="section">
      <h2>成员接入</h2>
      <p class="muted">将包含安装步骤和仓库地址的提示词发给成员。</p>
      <div class="actions">${btn('copy', '复制成员接入说明', 'secondary', '', 'copy')}${btn('join-form', '加入本地代码项目', 'link')}${btn('external', '查看仓库', 'link', 'https://github.com/' + team, 'external')}</div></section>
      <section class="section">
      <h2>本机 Curator</h2>
      <p class="state">${status.running ? '正在运行' : '尚未运行'}</p>
      <p class="meta">最近轮询　${esc(when(status.lastPollAt))}</p>${status.lastError ? `<p class="error">${esc(status.lastError)}</p>` : ''}<div class="actions">${btn('start', status.running ? '查看运行状态' : '启动本机 Curator', status.running ? 'secondary' : 'primary')}</div></section>
      <section class="section">
      <h2>最近处理与待审事项</h2>${recent || '<p class="muted">尚无本机处理记录。远端处理结果可在项目活动中查看。</p>'}</section>
      <section class="section">${btn('create-form', '创建其他知识库', 'secondary')}</section>`);
    return;
  }
  if (!project) throw Error('请先加入本地代码项目。');
  if (v === 'knowledge') {
    knowledge = await api.knowledge();
    renderKnowledge();
    return;
  }
  if (v === 'drafts') {
    drafts = await api.drafts();
    const d = drafts.find((d) => d.file === selected) || drafts[0];
    selected = d?.file || '';
    const items = drafts
      .map(
        (d) =>
          `<button type="button" class="list-button" data-act="draft" data-value="${esc(d.file)}" aria-current="${selected === d.file}"><strong>${esc(d.title)}</strong><small>${esc(d.id)}</small></button>`
      )
      .join('');
    const draft = d ? await api.draft(d.file) : null;
    const editor = draft
      ? `<div class="split">
      <section class="index" aria-label="草稿列表">${items}</section>
      <section class="detail">
      <div class="toolbar">
      <span class="meta" id="save-status">已保存到本机</span>${btn('preview', '预览分享', 'primary')}</div>
      <textarea class="draft-editor" aria-label="草稿正文" spellcheck="false"></textarea>
      <div id="save-recovery" hidden>${btn('copy-and-reload', '复制我的编辑并载入磁盘版本', 'secondary')}</div></section></div>`
      : empty('暂无待分享草稿', '成员 Agent 在任务中验证了可复用的经验后，草稿会出现在这里。');
    shell(
      heading(
        '草稿箱',
        '草稿保存在当前代码项目，确认分享后才会创建投稿。',
        btn('nav', '刷新', 'secondary', 'drafts', 'refresh')
      ) + editor
    );
    saved = draft?.body || '';
    dirtyFile = selected;
    const textarea = document.querySelector<HTMLTextAreaElement>('.draft-editor');
    if (textarea) textarea.value = saved;
    return;
  }
  const result = await api.activity();
  activities = result.items;
  const rows = activities
    .map(
      (a, i) =>
        `<button type="button" class="row-action" data-act="activity-item" data-value="${i}"><span><strong>${esc(a.title)}</strong><small>${a.kind === 'submission' ? '投稿 PR' : '我的 Bounty'} #${esc(a.number)}　${esc(a.next)}</small></span><span class="state">${esc(statusLabel(a.state))} ${icon('right')}</span></button>`
    )
    .join('');
  shell(
    heading(
      '活动',
      '当前项目的投稿和分派给你的 Bounty',
      btn('nav', '刷新', 'secondary', 'activity', 'refresh')
    ) +
      `<p class="meta ${result.stale ? 'warning' : ''}">${result.stale ? 'GitHub 暂时不可读。上次刷新' : '最近刷新'}　${esc(when(result.refreshedAt))}</p>${result.error ? `<p class="error">${esc(result.error)}</p>` : ''}${rows || empty(result.stale ? '暂无可用的活动数据' : '暂无项目活动', '确认分享草稿或收到 Bounty 后，可在这里查看进度。')}`
  );
}
function renderKnowledge() {
  if (!knowledge) return;
  const { snapshot, entries } = knowledge;
  const term = query.trim().toLocaleLowerCase();
  const matches = entries.filter((e) =>
    (e.title + '\n' + e.path + '\n' + e.body).toLocaleLowerCase().includes(term)
  );
  if (term) {
    const relevance = (entry: (typeof entries)[number]) => {
      const title = entry.title.toLocaleLowerCase();
      if (title === term) return 3;
      if (title.includes(term)) return 2;
      return Number(entry.path.toLocaleLowerCase().includes(term));
    };
    matches.sort((a, b) => relevance(b) - relevance(a));
  }
  const active = matches.find((e) => e.path === activeArticle) || matches[0];
  activeArticle = active?.path || '';
  const items = matches
    .map(
      (e) =>
        `<button type="button" class="list-button" data-act="article" data-value="${esc(e.path)}" aria-current="${e.path === activeArticle}"><strong>${esc(e.title)}</strong><small>${esc(e.path)}</small></button>`
    )
    .join('');
  const versionUrl =
    'https://github.com/' +
    snapshot.repo +
    '/blob/' +
    snapshot.commit +
    '/wiki/' +
    activeArticle.split('/').map(encodeURIComponent).join('/');
  shell(
    heading('团队知识', snapshot.repo, btn('sync', '刷新知识', 'secondary', '', 'refresh')) +
      `<div class="toolbar">
      <input type="search" id="search" aria-label="搜索团队知识" placeholder="搜索标题、正文或路径" value="${esc(query)}">
      <span class="meta ${snapshot.stale ? 'warning' : ''}">${snapshot.stale ? '正在使用离线快照' : '已同步'}　<span class="source">${esc(snapshot.commit.slice(0, 8))}</span><br>${esc(when(snapshot.syncedAt))}</span></div>
      ${
        active
          ? `<div class="split">
      <section class="index" aria-label="知识目录">${items}</section>
      <section class="detail">
      <div class="toolbar">
      <span class="source">${esc(active.path)}</span>${btn('external', '查看来源', 'link', versionUrl, 'external')}</div>
      <article class="markdown">${md.render(active.body)}</article></section></div>`
          : empty('没有匹配的条目', '试试其他关键词，或清除搜索条件浏览全部条目。')
      }`
  );
}
function queueSave() {
  clearTimeout(saveTimer);
  const file = dirtyFile;
  const editor = document.querySelector<HTMLTextAreaElement>('.draft-editor');
  if (!file || !editor) return Promise.resolve();
  const body = editor.value;
  const task = saves
    .catch(() => {})
    .then(async () => {
      if (body === saved || file !== dirtyFile) return;
      const recovery = document.querySelector<HTMLElement>('#save-recovery');
      try {
        await api.save(file, body, saved);
      } catch (err) {
        if (recovery) recovery.hidden = false;
        const status = document.querySelector('#save-status');
        if (status) status.textContent = '编辑尚未保存';
        throw err;
      }
      if (recovery) recovery.hidden = true;
      saved = body;
      const status = document.querySelector('#save-status');
      if (status && editor.value === body) status.textContent = '已保存到本机';
    });
  saves = task;
  return task;
}
function activityItem(index: number) {
  const a = activities[index];
  if (!a) return;
  modal(
    a.title,
    `<p class="meta">${a.kind === 'submission' ? '投稿 PR' : 'Bounty'} #${esc(a.number)}</p>
      <p class="state">${esc(statusLabel(a.state))}</p><p>${esc(a.next)}</p>${a.assignees?.length ? `<p>负责人　${esc(a.assignees.join(', '))}</p>` : ''}${
        a.recentReply
          ? `<h3>最近回复</h3>
      <div class="markdown">${md.render(a.recentReply)}</div>`
          : ''
      }<div class="actions">${btn('external', a.kind === 'submission' ? '打开投稿 PR' : '打开 Bounty', 'secondary', a.url, 'external')}${a.entryUrl ? btn('external', '打开正式条目', 'primary', a.entryUrl, 'external') : ''}</div>
      <div class="actions end">${btn('close', '关闭')}</div>`
  );
}
async function act(action: string, value: string) {
  if (action === 'close') {
    closeModal();
    return;
  }
  if (action === 'switch') return switcher();
  if (action === 'back') {
    if (project) return navigate('knowledge');
    if (team) return navigate('admin');
    return welcome();
  }
  if (action === 'create-form' || action === 'init-form') return form('create', action === 'init-form');
  if (action === 'join-form') return form('join');
  if (action === 'choose-dir') {
    const dir = await api.chooseDirectory();
    if (dir) document.querySelector<HTMLInputElement>('[name=dir]')!.value = dir;
    return;
  }
  if (action === 'select') {
    await api.select(value);
    return openProject();
  }
  if (action === 'team') {
    await api.selectTeam(value);
    home = await api.home();
    team = value;
    project = null;
    return navigate('admin');
  }
  if (action === 'nav') return navigate(value as View);
  if (action === 'draft') {
    selected = value;
    return navigate('drafts');
  }
  if (action === 'article') {
    activeArticle = value;
    return renderKnowledge();
  }
  if (action === 'copy-and-reload') {
    clearTimeout(saveTimer);
    await saves.catch(() => {});
    const editor = document.querySelector<HTMLTextAreaElement>('.draft-editor');
    const currentText = editor?.value;
    if (currentText === undefined) return;
    await api.copyDraftText(currentText);
    await navigate('drafts');
    return report('你的编辑已复制，编辑器已载入磁盘版本');
  }
  if (action === 'activity-item') return activityItem(Number(value));
  if (action === 'external') return api.open(value);
  if (action === 'sync') {
    const s = await api.sync();
    await navigate('knowledge');
    return report(s.stale ? '使用上次成功同步的版本' : '团队知识已刷新');
  }
  if (action === 'copy') {
    await api.copyPrompt(team);
    return report('成员接入说明已复制');
  }
  if (action === 'start') {
    await api.start(team);
    await navigate('admin');
    return report('已取得 Curator 运行状态');
  }
  if (action === 'preview') {
    const p = await api.preview(selected);
    modal(
      '确认分享草稿',
      `<p>目标仓库　<strong>${esc(p.repo)}</strong></p><p class="meta">以下为将提交到 GitHub 的完整 Markdown 正文。</p><pre class="preview-body" data-testid="preview-body"></pre><div class="actions end">${btn('close', '继续编辑')}${btn('publish', '确认分享并提交 PR', 'primary', p.token)}</div>`
    );
    document.querySelector<HTMLElement>('[data-testid=preview-body]')!.textContent = p.body;
    return;
  }
  if (action === 'publish') {
    const result = await api.publish(value);
    closeModal();
    await navigate('drafts');
    modal(
      '投稿已提交',
      `<p>已在 ${esc(team)} 创建或找到投稿 PR #${esc(result.number)}。</p><div class="actions end">${btn('nav', '查看活动', 'secondary', 'activity')}${btn('external', '打开投稿 PR', 'primary', result.url, 'external')}</div>`
    );
    return;
  }
}
async function perform(task: () => Promise<unknown>, flush = true) {
  if (busy) return;
  busy = true;
  const progress = document.querySelector<HTMLElement>('#loading')!;
  progress.hidden = false;
  document.querySelector<HTMLElement>('#notice')!.hidden = true;
  try {
    if (flush) await queueSave();
    await task();
  } catch (err) {
    const slot = document.querySelector<HTMLElement>('form .error');
    if (slot)
      slot.textContent = (err instanceof Error ? err.message : String(err)).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
      );
    else report(err, true);
  } finally {
    progress.hidden = true;
    busy = false;
  }
}
document.addEventListener('click', (event) => {
  const target = event.target as Element;
  const button = target.closest<HTMLElement>('[data-act]');
  if (button) {
    event.preventDefault();
    const action = button.dataset.act!;
    void perform(() => act(action, button.dataset.value || ''), action !== 'copy-and-reload');
    return;
  }
  const anchor = target.closest<HTMLAnchorElement>('article.markdown a,.modal .markdown a');
  if (!anchor) return;
  event.preventDefault();
  const href = anchor.getAttribute('href') || '';
  if (href.startsWith('https://github.com/')) {
    void perform(() => api.open(href));
    return;
  }
  if (view !== 'knowledge' || !knowledge) return;
  const targetUrl = new URL(
    href,
    'https://snapshot.invalid/' + activeArticle.split('/').map(encodeURIComponent).join('/')
  );
  if (targetUrl.origin !== 'https://snapshot.invalid') return;
  const entry = decodeURIComponent(targetUrl.pathname.slice(1));
  if (knowledge.entries.some((e) => e.path === entry)) {
    query = '';
    activeArticle = entry;
    renderKnowledge();
  }
});
document.addEventListener('submit', (event) => {
  event.preventDefault();
  const f = event.target as HTMLFormElement,
    data = new FormData(f);
  const v = (key: string) => String(data.get(key) || '').trim();
  void perform(async () => {
    if (f.dataset.form === 'join') {
      await api.join(v('dir'), v('repo'));
      await openProject();
      return;
    }
    const result =
      f.dataset.form === 'create'
        ? await api.create(v('owner'), v('name'), v('visibility') as 'private' | 'public')
        : await api.initialize(v('repo'));
    home = await api.home();
    project = null;
    team = result.repo;
    await navigate('admin');
    report('知识库已初始化');
  });
});
document.addEventListener('input', (event) => {
  const target = event.target as HTMLTextAreaElement;
  if (target.id === 'search') {
    query = target.value;
    activeArticle = '';
    const caret = target.selectionStart;
    renderKnowledge();
    const search = document.querySelector<HTMLInputElement>('#search')!;
    search.focus();
    search.setSelectionRange(caret, caret);
    return;
  }
  if (!target.matches('.draft-editor')) return;
  document.querySelector('#save-status')!.textContent = '正在保存…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void queueSave().catch((err) => report(err, true)), 180);
});
async function boot() {
  home = await api.home();
  team = home.activeTeam || '';
  if (home.activeProject) {
    try {
      await openProject();
      return;
    } catch (err) {
      report(err, true);
    }
  }
  if (team) await navigate('admin');
  else welcome();
}
api.onClosing(async () => {
  try {
    await queueSave();
  } catch (err) {
    report(err, true);
    throw err;
  }
});
void boot().catch((err) => {
  welcome();
  report(err, true);
});
