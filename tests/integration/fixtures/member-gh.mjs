#!/usr/bin/env node
// Minimal GitHub surface used by this integration case. Git transport remains real.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const command = args.slice(0, 2).join(' ');
const store = process.env.GH_STATE;
const state = JSON.parse(readFileSync(store, 'utf8'));
const value = (flag) => args[args.indexOf(flag) + 1];
const emit = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value));
const login = state.login || 'demo';
function matching(rows) {
  return rows.filter((row) => {
    const requestedState = args.includes('--state') ? value('--state') : 'open';
    return (
      (requestedState === 'all' || row.state.toLowerCase() === requestedState) &&
      args.every(
        (arg, i) =>
          arg !== '--label' ||
          row.labels.some((label) => label.name.toLowerCase() === args[i + 1].toLowerCase()),
      ) &&
      (!args.includes('--author') || row.author?.login === value('--author')) &&
      (!args.includes('--assignee') ||
        (row.assignees ?? []).some((assignee) => assignee.login === value('--assignee')))
    );
  });
}
function timelineOf(row) {
  return (
    row.timeline ?? [
      ...(row.assignees ?? []).map((assignee) => ({ event: 'assigned', assignee })),
      ...(row.labels ?? []).map((label) => ({ event: 'labeled', label })),
      ...(row.comments ?? []).map((c) => ({ event: 'commented', user: c.author, body: c.body })),
    ]
  );
}
const apiPath = args.find((arg) => arg.startsWith('repos/'));
const itemId = apiPath?.match(/\/issues\/(\d+)$/);
if (args[0] === 'api' && itemId) {
  const n = Number(itemId[1]);
  const pr = Object.values(state.pulls ?? {}).find((p) => p.number === n);
  const row = pr ?? state.issues?.find((i) => i.number === n);
  if (!row) process.exit(1);
  if (
    pr?.advanceAfterPush &&
    args[2] !== 'PATCH' &&
    execFileSync('git', ['rev-parse', 'refs/heads/' + pr.headRefName], {
      cwd: process.env.GH_BARE,
      encoding: 'utf8',
    }).trim() !== pr.advanceAfterPush
  ) {
    const previous = pr.updatedAt;
    delete pr.advanceAfterPush;
    pr.updatedAt = new Date(Date.now() + 5000).toISOString();
    writeFileSync(store, JSON.stringify(state));
    pr.updatedAt = previous;
  }
  if (args[2] === 'PATCH') {
    const patch = JSON.parse(readFileSync(0, 'utf8'));
    if (
      row.timeline ||
      row.labels.some((l) => l.name === 'needs-human') ||
      patch.labels?.includes('needs-human')
    ) {
      row.timeline = timelineOf(row);
      const changed = (before, after, add, remove, field, key) => {
        if (!after) return;
        const append = (event, value) =>
          row.timeline.push({ event, actor: { login }, [field]: { [key]: value } });
        for (const value of before) if (!after.includes(value)) append(remove, value);
        for (const value of after) if (!before.includes(value)) append(add, value);
      };
      changed(
        (row.assignees ?? []).map((a) => a.login),
        patch.assignees,
        'assigned',
        'unassigned',
        'assignee',
        'login',
      );
      changed(
        row.labels.map((l) => l.name),
        patch.labels,
        'labeled',
        'unlabeled',
        'label',
        'name',
      );
    }
    if (patch.labels) row.labels = patch.labels.map((name) => ({ name }));
    if (patch.assignees) row.assignees = patch.assignees.map((login) => ({ login }));
    row.updatedAt = new Date().toISOString();
    writeFileSync(store, JSON.stringify(state));
  }
  emit({
    ...row,
    updated_at: row.updatedAt ?? row.updated_at,
    state: row.state.toLowerCase(),
    user: row.user ?? row.author,
    pull_request: pr ? {} : undefined,
  });
  process.exit(0);
} else if (args[0] === 'api' && /\/pulls\/\d+\/comments/.test(apiPath)) {
  emit([[]]);
  process.exit(0);
} else if (args[0] === 'api' && apiPath?.includes('/collaborators/')) {
  emit({ permission: 'write' });
  process.exit(0);
}

switch (command) {
  case 'pr diff':
    emit(Object.values(state.pulls).find((p) => p.number === Number(args[2])).patch ?? '');
    break;
  case 'pr comment': {
    const pr = Object.values(state.pulls).find((p) => p.number === Number(args[2]));
    (pr.comments ??= []).push({ author: { login }, body: readFileSync(0, 'utf8') });
    writeFileSync(store, JSON.stringify(state));
    emit(pr.url);
    break;
  }
  case 'repo view':
    emit({
      hasIssuesEnabled: true,
      defaultBranchRef: { name: 'main' },
      viewerPermission: state.viewerPermission || 'ADMIN',
    });
    break;
  case 'api user':
    if (state.offline) process.exit(1);
    emit(login);
    break;
  case 'label list':
    emit((state.labels ?? []).map((name) => ({ name })));
    break;
  case 'label create':
    if (!state.labels.includes(args[2])) state.labels.push(args[2]);
    writeFileSync(store, JSON.stringify(state));
    break;
  case 'pr list':
    emit(
      matching(Object.values(state.pulls)).filter(
        (p) =>
          (!args.includes('--head') || p.headRefName === value('--head')) &&
          (!args.includes('--base') || p.baseRefName === value('--base')),
      ),
    );
    break;
  case 'pr view': {
    if (state.failPrView) {
      console.error('测试中断：无法获取 PR 详情');
      process.exit(1);
    }
    const pr = Object.values(state.pulls).find(
      (row) => row.number === Number(args[2]) || row.url === args[2],
    );
    if (!pr) process.exit(1);
    if (!pr.headRefOid && value('--json')?.includes('headRefOid') && pr.state === 'OPEN') {
      pr.headRefOid = execFileSync('git', ['rev-parse', 'refs/heads/' + pr.headRefName], {
        cwd: pr.isCrossRepository ? state.forkDir : process.env.GH_BARE,
        encoding: 'utf8',
      }).trim();
    }
    emit(pr);
    break;
  }
  case 'api --paginate': {
    if (/\/issues\?per_page=100&state=(all|open)(?:&creator=[^&]+)?$/.test(args[3] ?? '')) {
      if (state.omitAssignments && args[3].includes('state=open')) {
        emit([[]]);
        break;
      }
      emit([
        (state.issues ?? []).filter(
          (i) =>
            !args[3].includes('&creator=') ||
            i.user?.login === decodeURIComponent(args[3].split('&creator=')[1]),
        ),
      ]);
      break;
    }
    if (args[2] === '--slurp' && args[3]?.includes('/issues?state=all&labels=bounty,project:')) {
      emit([(state.issues ?? []).map((i) => ({ body: i.body, user: i.author, html_url: i.url }))]);
      break;
    }
    const comments = args[3]?.match(/\/issues\/(\d+)\/comments\?per_page=100$/);
    if (comments && args[2] === '--slurp') {
      const issue = state.issues.find((i) => i.number === Number(comments[1]));
      emit([issue.comments.map((c) => ({ body: c.body, user: c.author, html_url: issue.url }))]);
      break;
    }
    const timeline = args[3]?.match(/\/issues\/(\d+)\/timeline\?per_page=100$/);
    if (timeline && args[2] === '--slurp') {
      const issue = [...(state.issues ?? []), ...Object.values(state.pulls ?? {})].find(
        (i) => i.number === Number(timeline[1]),
      );
      emit([timelineOf(issue)]);
      break;
    }
    if (
      !args[2].includes('/issues?state=open&labels=bounty,project:storefront&per_page=100&assignee=' + login)
    )
      process.exit(2);
    emit(
      (state.issues || [])
        .filter(
          (i) =>
            i.state === 'OPEN' &&
            i.assignees.some((a) => a.login === login) &&
            i.labels.some((l) => l.name === 'bounty'),
        )
        .map((i) => i.number)
        .join('\n'),
    );
    break;
  }
  case 'issue comment': {
    const issue = state.issues.find((i) => i.number === Number(args[2]));
    const body = readFileSync(0, 'utf8');
    issue.comments.push({ author: { login }, body });
    issue.timeline?.push({ event: 'commented', user: { login }, body });
    if (state.loseCommentResponse) {
      delete state.loseCommentResponse;
      writeFileSync(store, JSON.stringify(state));
      process.exit(1);
    }
    writeFileSync(store, JSON.stringify(state));
    emit(issue.url);
    break;
  }
  case 'issue edit': {
    const issue = state.issues.find((i) => i.number === Number(args[2]));
    const label = value('--add-label');
    if (!state.labels.includes(label)) process.exit(1);
    if (!issue.labels.some((l) => l.name === label)) issue.labels.push({ name: label });
    writeFileSync(store, JSON.stringify(state));
    emit(issue.url);
    break;
  }
  case 'issue create': {
    if (state.offline) {
      console.error('GitHub 暂时无法连接');
      process.exit(1);
    }
    if (value('--repo') !== process.env.SUPERWIKI_TEST_REPO || value('--body-file') !== '-') process.exit(2);
    const issues = (state.issues ??= []);
    const number = Math.max(0, ...issues.map((issue) => issue.number)) + 1;
    const url = 'https://github.com/' + value('--repo') + '/issues/' + number;
    issues.push({
      number,
      url,
      title: value('--title'),
      body: readFileSync(0, 'utf8'),
      labels: args.flatMap((v, i) => (v === '--label' ? [{ name: args[i + 1] }] : [])),
      author: { login },
      assignees: [],
      comments: [],
      state: 'OPEN',
      updatedAt: new Date().toISOString(),
    });
    writeFileSync(store, JSON.stringify(state));
    if (state.loseIssueResponse) {
      delete state.loseIssueResponse;
      writeFileSync(store, JSON.stringify(state));
      process.exit(1);
    }
    emit(url);
    break;
  }
  case 'issue close':
  case 'issue reopen': {
    const issue = state.issues.find((i) => i.number === Number(args[2]));
    issue.state = command === 'issue close' ? 'CLOSED' : 'OPEN';
    writeFileSync(store, JSON.stringify(state));
    break;
  }
  case 'issue view':
    emit(state.issues.find((issue) => issue.number === Number(args[2])));
    break;
  case 'issue list':
    emit(
      matching(state.issues || [])
        .filter((issue) => issue.number !== state.unindexedIssue)
        .slice(0, args.includes('--limit') ? Number(value('--limit')) : undefined),
    );
    break;
  case 'api --method': {
    if (args[2] === 'POST' && args[3] === 'repos/' + process.env.SUPERWIKI_TEST_REPO + '/issues') {
      const data = JSON.parse(readFileSync(0, 'utf8')),
        issues = (state.issues ??= []),
        number = issues.length + 1;
      const row = {
        ...data,
        labels: data.labels.map((name) => ({ name })),
        author: { login },
        assignees: (data.assignees ?? []).map((login) => ({ login })),
        comments: [],
        updated_at: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        url: 'https://github.com/' + process.env.SUPERWIKI_TEST_REPO + '/issues/' + number,
        number,
        state: 'open',
        user: { login },
        html_url: 'https://github.com/' + process.env.SUPERWIKI_TEST_REPO + '/issues/' + number,
      };
      issues.push(row);
      writeFileSync(store, JSON.stringify(state));
      emit(row);
      break;
    }
    const pr = Object.values(state.pulls).find(
      (p) => args[3] === 'repos/' + process.env.SUPERWIKI_TEST_REPO + '/pulls/' + p.number,
    );
    if (args[2] !== 'PATCH' || !pr || pr.state !== 'OPEN') process.exit(1);
    pr.body = JSON.parse(readFileSync(0, 'utf8')).body;
    writeFileSync(store, JSON.stringify(state));
    break;
  }
  case 'pr create': {
    if (state.failNextCreate) {
      delete state.failNextCreate;
      writeFileSync(store, JSON.stringify(state));
      console.error('测试中断：PR 暂时无法创建');
      process.exit(1);
    }
    const source = value('--head');
    const head = source.split(':').at(-1);
    const fork = source !== head;
    const [owner, name] = (fork ? state.fork : process.env.SUPERWIKI_TEST_REPO).split('/');
    if (state.pulls[head]) process.exit(1);
    const number = Object.keys(state.pulls).length + 1;
    const url = 'https://github.com/' + process.env.SUPERWIKI_TEST_REPO + '/pull/' + number;
    state.pulls[head] = {
      number,
      url,
      baseRefName: value('--base'),
      headRefName: head,
      headRepositoryOwner: { login: owner },
      headRepository: { name },
      isCrossRepository: fork,
      title: value('--title'),
      body: value('--body'),
      updatedAt: new Date().toISOString(),
      state: 'OPEN',
      labels: args.flatMap((v, i) => (v === '--label' ? [{ name: args[i + 1] }] : [])),
      author: { login },
      comments: [],
      assignees: [],
      files: [],
      mergeCommit: null,
    };
    if (head.startsWith('submissions/'))
      state.pulls[head].firstCommit = execFileSync('git', ['rev-parse', head], {
        cwd: process.env.GH_BARE,
        encoding: 'utf8',
      }).trim();
    if (state.loseCreateResponse) {
      delete state.loseCreateResponse;
      writeFileSync(store, JSON.stringify(state));
      process.exit(1);
    }
    writeFileSync(store, JSON.stringify(state));
    emit(url);
    break;
  }
  default: {
    if (
      state.fork &&
      args[0] === 'api' &&
      [state.fork, process.env.SUPERWIKI_TEST_REPO].some((slug) => args[1] === 'repos/' + slug)
    ) {
      emit({ full_name: args[1].slice(6), source: { full_name: process.env.SUPERWIKI_TEST_REPO } });
      break;
    }
    const commits = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/commits\?per_page=1$/.exec(args[1]);
    if (args[0] === 'api' && commits && value('--jq') === '.[0].sha') {
      emit(Object.values(state.pulls).find((pr) => pr.number === Number(commits[1])).firstCommit);
      break;
    }
    console.error('unsupported gh invocation', args);
    process.exit(2);
  }
}
