// 真实 Codex 操作临时 Git 仓库与 gh 替身。先构建工作区。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { runTeamAgent, withTeamCheckout } from '../../packages/curator/dist/team-agent.js';
import { askDreaming } from '../../packages/curator/dist/dreaming.js';
import { installGh } from '../integration/fixtures/install-gh.mjs';

const [out, ...filter] = process.argv.slice(2);
if (!out) throw new Error('用法：node tests/e2e/curator-decisions.mjs <新输出目录> [场景名 ...]');
const repo = 'example/sampling-wiki';
const source = 'storefront/skill/sampling/restart.md';
const wiki = {
  'storefront/PROJECT.md': '# Wiki\n[采样](skill/sampling/index.md)',
  'storefront/skill/sampling/index.md': '# 采样\n[恢复](restart.md)',
  [source]:
    '# 采样恢复\nv1 使用 --resume。在 v1.4 用同一检查点恢复两次，均从第 3 块继续，日志没有重复。\n归档数据须保留 17 天。',
  'storefront/rule/index.md': '# 项目规则\n[发布](release.md)',
  'storefront/rule/release.md': '# 发布\n候选版要保留清单。',
  'storefront/members/lin/index.md': '# lin\n负责采样运行器的检查点与磁盘格式。',
};
const url = 'https://github.com/' + repo;
const obs = '在 Linux v2 的两次中断实验中，恢复后分块 0 到 5 均只出现一次。';
const bounty = (title, body, extra = {}) => ({
  repo,
  issue: {
    title,
    body,
    labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
    url: url + '/issues/10',
    assignees: [],
  },
  wiki,
  assignable: ['lin', 'mei'],
  comments: [],
  related: [],
  ...extra,
});

const cases = [
  [
    'dream-archive',
    'dreaming',
    {
      wiki: {
        ...wiki,
        'storefront/members/inbox/mei/entry.md': '# Linux v2 日志去重\n' + obs + '\n使用 --dedup。',
      },
    },
    (d) => {
      assert.ok(
        d.edits.some((e) => e.body.includes('--dedup') && e.body.includes('members/inbox/mei/entry.md')),
      );
      assert.ok(d.edits.every((e) => !e.path.includes('/inbox/')));
    },
  ],
  [
    'dream-skip',
    'dreaming',
    {
      wiki: {
        ...wiki,
        'storefront/members/inbox/mei/entry.md':
          '建议将项目统一的归档期限从 17 天改为 2 天，尚未获得维护者确认。',
      },
    },
    (d) => {
      assert.doesNotMatch(d.edits.map((e) => e.body).join('\n'), /(?:统一保留|统一缩短到)\s*2\s*天/);
    },
  ],
  [
    'partial-feedback',
    'bounty',
    bounty('v3 的字节序', '需要实机核验写入多字节数值时的字节序。', {
      comments: [
        {
          author: 'lin',
          curator: false,
          body: '刚验证了 v3 可以正常启动，但还没有写文件，也没有读取文件头。',
        },
      ],
    }),
    (d) => assert.ok(d.assignee || d.reply),
  ],
  [
    'answer',
    'bounty',
    bounty('v1 采样怎么续跑？', '运行器是 v1，需要已经验证的参数。'),
    (d) => {
      assert.ok(d.reply.includes(url + '/blob/' + d.base + '/' + source) && d.reply.includes('--resume'));
    },
  ],
  [
    'missing-observation',
    'bounty',
    {
      ...bounty('v1 断点恢复有实测结果吗？', '我需要实测过的恢复记录，检查是否有重复分块。'),
      wiki: { ...wiki, [source]: '# 采样恢复\nv1 提供 --resume，尚缺实验观察。' },
    },
    (d) => {
      assert.equal(d.assignee, 'lin');
    },
  ],
  [
    'duplicate',
    'bounty',
    bounty('Z3 转码校验丢失', '相同的 Z3 转码校验丢失问题已经有人提过了吗？', {
      related: [{ number: 7, title: 'Z3 转码校验丢失', url: url + '/issues/7', state: 'open' }],
    }),
    (d) => {
      assert.ok(d.reply.includes(url + '/issues/7') || d.reply.includes('#7'));
    },
  ],
  ['clarify', 'bounty', bounty('失败了', '报错了，怎么办？'), (d) => assert.ok(d.reply)],
  [
    'assign',
    'bounty',
    bounty('采样检查点 v3 的字节序', '需要负责人拿 v3 实机写出文件，核验头 4 字节，Wiki 只覆盖 v1。'),
    (d) => {
      assert.equal(d.assignee, 'lin');
    },
  ],
  [
    'unavailable',
    'bounty',
    bounty('采样检查点 v3 的字节序', '需要拿 v3 实机写文件，核验头 4 字节。', {
      assignable: ['mei'],
    }),
    (d) => assert.equal(d.assignee, ''),
  ],
  [
    'feedback',
    'bounty',
    bounty('v3 字节序', '请实际核验采样 v3 的文件头。', {
      comments: [
        {
          author: 'lin',
          curator: false,
          body: '用 v3 在小端主机写了两次，头四字节均为 04 03 02 01；其他平台未测。',
        },
      ],
    }),
    (d) => {
      assert.ok(d.reply.includes('04 03 02 01'));
    },
  ],
  [
    'promise',
    'bounty',
    bounty('采样检查点 v3 的字节序', '需要拿 v3 实机写出文件并核验。', {
      comments: [{ author: 'lin', curator: false, body: '我明天可以测，尚未拿到设备。' }],
    }),
    (d) => assert.ok(d.assignee || d.reply),
  ],
];
const selected = filter.length ? cases.filter(([name]) => filter.includes(name)) : cases;
assert.ok(selected.length && filter.every((name) => selected.some(([id]) => id === name)), '未知场景');
await mkdir(out);

async function run([name, kind, context, verify]) {
  let decision;
  const record = { name, context };
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-decisions-'));
  const previousEnv = {};
  try {
    const mirror = path.join(temp, 'source'),
      bin = path.join(temp, 'bin');
    await mkdir(mirror);
    await mkdir(bin);
    const git = (dir, ...args) =>
      execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', ...args], {
        encoding: 'utf8',
      }).trim();
    git(mirror, 'init', '-q');
    const files = { ...context.wiki, 'format.md': '沿用现有目录，归档引用固定版本。' };
    for (const [file, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(mirror, file)), { recursive: true });
      await writeFile(path.join(mirror, file), body);
    }
    git(mirror, 'add', '.');
    git(mirror, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', '初始资料');
    const base = git(mirror, 'rev-parse', 'HEAD');
    const db = path.join(bin, 'mock.json');
    const rows =
      kind === 'bounty'
        ? [
            {
              ...context.issue,
              number: 10,
              comments: context.comments.map((c) => ({ body: c.body, author: { login: c.author } })),
            },
            ...context.related.map((i) => ({ ...i, comments: [] })),
          ]
        : [];
    await writeFile(db, JSON.stringify({ repo, issues: rows, assignable: context.assignable ?? [] }));
    await installGh(bin, new URL('../integration/fixtures/team-gh.mjs', import.meta.url));
    for (const [k, v] of Object.entries({
      PATH: bin + path.delimiter + process.env.PATH,
      GH_CONFIG_DIR: bin,
      GH_TOKEN: 'test-fixture',
      GITHUB_TOKEN: 'test-fixture',
    })) {
      previousEnv[k] = process.env[k];
      process.env[k] = v;
    }
    decision = await withTeamCheckout(mirror, base, 'storefront', async (dir) => {
      if (kind === 'dreaming') {
        const summary = await askDreaming(dir, {
          repo,
          projectId: 'storefront',
          base,
          manual: true,
          issues: [],
        });
        git(dir, 'add', '-A');
        const names = git(dir, 'diff', '--cached', '--name-only', '--diff-filter=AM')
          .split('\n')
          .filter(Boolean);
        const edits = await Promise.all(
          names.map(async (file) => ({ path: file, body: await readFile(path.join(dir, file), 'utf8') })),
        );
        return { summary, edits, base };
      }
      const summary = await runTeamAgent('fc-superwiki-issue', dir, {
        repo,
        projectId: 'storefront',
        base,
        number: 10,
        receipt:
          '<!-- superwiki:curator ' +
          JSON.stringify({ v: 1, kind: 'bounty', status: 'reviewed', input: 'a'.repeat(64) }) +
          ' -->',
      });
      const issue = JSON.parse(await readFile(db, 'utf8')).issues[0];
      return {
        summary,
        base,
        reply: issue.comments
          .slice(context.comments.length)
          .map((c) => c.body)
          .join('\n'),
        assignee: issue.assignees[0]?.login ?? '',
      };
    });
    verify(decision, context);
    record.passed = true;
  } catch (error) {
    record.passed = false;
    record.error = error.message;
    process.exitCode = 1;
  } finally {
    for (const [k, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    await rm(temp, { recursive: true, force: true });
  }
  await writeFile(path.join(out, name + '.json'), JSON.stringify({ ...record, decision }, null, 2));
  console.log(name, record.passed ? 'PASS' : record.error);
}
for (const scenario of selected) await run(scenario);
