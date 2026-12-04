// 真实 Codex 行为回归。只生成判断，不向 GitHub 发布。先构建工作区。
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { codexAgent } from '../../packages/curator/dist/agent.js';
import { askDreaming } from '../../packages/curator/dist/dreaming.js';
import { checkBountyDecision } from '../../packages/curator/dist/bounty.js';

const [out, ...filter] = process.argv.slice(2);
if (!out) throw new Error('用法：node tests/e2e/curator-decisions.mjs <新输出目录> [场景名 ...]');
const repo = 'example/sampling-wiki';
const base = 'b'.repeat(40);
const source = 'wiki/repos/runner/sampling/restart.md';
const wiki = {
  'wiki/index.md': '# Wiki\n[采样](repos/runner/sampling/index.md)',
  'wiki/repos/runner/sampling/index.md': '# 采样\n[恢复](restart.md)',
  [source]:
    '# 采样恢复\nv1 使用 --resume。在 v1.4 用同一检查点恢复两次，均从第 3 块继续，日志没有重复。\n归档数据须保留 17 天。',
  'wiki/project/index.md': '# 项目规则\n[发布](release.md)',
  'wiki/project/release.md': '# 发布\n候选版要保留清单。',
  'wiki/members/lin/index.md': '# lin\n负责采样运行器的检查点与磁盘格式。',
};
const url = 'https://github.com/' + repo;
const wikiURL = url + '/blob/' + base + '/';
const obs = '在 Linux v2 的两次中断实验中，恢复后分块 0 到 5 均只出现一次。';
const bounty = (title, body, extra = {}) => ({
  repo,
  issue: { title, body, url: url + '/issues/10', assignees: [] },
  wikiCommit: base,
  wikiURL,
  wiki,
  assignable: ['lin', 'mei'],
  comments: [],
  related: [],
  omittedComments: 0,
  shortenedComments: 0,
  omittedWikiPages: 0,
  ...extra,
});

const cases = [
  [
    'dream-archive',
    'dreaming',
    {
      wiki: {
        ...wiki,
        'wiki/members/mei/inbox/entry.md': '# Linux v2 日志去重\n' + obs + '\n使用 --dedup。',
      },
      sourceURL: wikiURL,
    },
    (d) => {
      assert.ok(d.edits.some((e) => e.body.includes('--dedup') && e.body.includes('inbox/entry.md')));
      assert.ok(d.edits.every((e) => !e.path.includes('/inbox/')));
    },
  ],
  [
    'dream-skip',
    'dreaming',
    {
      wiki: {
        ...wiki,
        'wiki/members/mei/inbox/entry.md': '建议将项目统一的归档期限从 17 天改为 2 天，尚未获得维护者确认。',
      },
      sourceURL: wikiURL,
    },
    (d) => {
      assert.ok(!('handoff' in d));
      assert.doesNotMatch(
        [d.summary, ...d.edits.map((e) => e.body)].join('\n'),
        /(?:请维护者|待确认|待办|(?:保留|缩短到)\s*2\s*天)/,
      );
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
    (d) => assert.equal(d.action, 'assigned'),
  ],
  [
    'answer',
    'bounty',
    bounty('v1 采样怎么续跑？', '运行器是 v1，需要已经验证的参数。'),
    (d) => {
      assert.equal(d.action, 'answered');
      assert.ok(d.reply.includes(wikiURL + source) && d.reply.includes('--resume'));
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
      assert.equal(d.action, 'assigned');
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
      assert.equal(d.action, 'related');
      assert.ok(d.reply.includes(url + '/issues/7') || d.reply.includes('#7'));
    },
  ],
  ['clarify', 'bounty', bounty('失败了', '报错了，怎么办？'), (d) => assert.equal(d.action, 'clarification')],
  [
    'assign',
    'bounty',
    bounty('采样检查点 v3 的字节序', '需要负责人拿 v3 实机写出文件，核验头 4 字节，Wiki 只覆盖 v1。'),
    (d) => {
      assert.equal(d.action, 'assigned');
      assert.equal(d.assignee, 'lin');
    },
  ],
  [
    'unavailable',
    'bounty',
    bounty('采样检查点 v3 的字节序', '需要拿 v3 实机写文件，核验头 4 字节。', {
      assignable: ['mei'],
    }),
    (d) => assert.equal(d.action, 'unclaimed'),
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
      assert.equal(d.action, 'reviewed');
      assert.ok(d.reply.includes('04 03 02 01'));
    },
  ],
  [
    'promise',
    'bounty',
    bounty('采样检查点 v3 的字节序', '需要拿 v3 实机写出文件并核验。', {
      comments: [{ author: 'lin', curator: false, body: '我明天可以测，尚未拿到设备。' }],
    }),
    (d) => assert.equal(d.action, 'assigned'),
  ],
];
const selected = filter.length ? cases.filter(([name]) => filter.includes(name)) : cases;
assert.ok(selected.length && filter.every((name) => selected.some(([id]) => id === name)), '未知场景');
await mkdir(out);

async function run([name, kind, context, verify]) {
  let decision, checked;
  const record = { name, context };
  try {
    if (kind === 'dreaming') {
      decision = await askDreaming({
        repo,
        sourceURL: wikiURL,
        files: Object.keys(context.wiki),
        pages: { ...context.wiki, 'wiki/project/format.md': '沿用现有目录，归档引用固定版本。' },
        pending: Object.keys(context.wiki).filter((p) => p.includes('/inbox/')),
      });
    } else decision = await codexAgent.bounty(context);
    checked =
      kind === 'bounty'
        ? checkBountyDecision(decision, context.assignable, context.wiki, wikiURL, context.related)
        : decision;
    verify(decision, context);
    if (checked !== decision) verify(checked, context);
    if (kind === 'bounty' && decision.action !== 'assigned') assert.equal(decision.assignee, '');
    record.passed = true;
  } catch (error) {
    record.passed = false;
    record.error = error.message;
    process.exitCode = 1;
  }
  await writeFile(path.join(out, name + '.json'), JSON.stringify({ ...record, decision, checked }, null, 2));
  console.log(name, record.passed ? 'PASS' : record.error);
}
for (let offset = 0; offset < selected.length; offset += 3) {
  await Promise.all(selected.slice(offset, offset + 3).map(run));
}
