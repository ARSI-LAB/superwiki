// 真实 Codex 行为回归。只生成判断，不向 GitHub 发布。先构建工作区。
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { codexAgent } from '../../packages/curator/dist/agent.js';
import { reviewReason } from '../../packages/curator/dist/repository.js';
import { checkBountyDecision } from '../../packages/curator/dist/bounty.js';

const [out, ...filter] = process.argv.slice(2);
if (!out) throw new Error('用法：node tests/e2e/curator-decisions.mjs <新输出目录> [场景名 ...]');
const repo = 'example/sampling-wiki';
const base = 'b'.repeat(40);
const source = 'wiki/domains/sampling/restart.md';
const wiki = {
  'wiki/index.md': '# Wiki\n[采样](domains/sampling/index.md)',
  'wiki/domains/sampling/index.md': '# 采样\n[恢复](restart.md)',
  [source]:
    '# 采样恢复\nv1 使用 --resume。在 v1.4 用同一检查点恢复两次，均从第 3 块继续，日志没有重复。\n归档数据须保留 17 天。',
  'wiki/project/index.md': '# 项目规则\n[发布](release.md)',
  'wiki/project/release.md': '# 发布\n候选版要保留清单。',
  'wiki/members/lin/index.md': '# lin\n负责采样运行器的检查点与磁盘格式。',
};
const url = 'https://github.com/' + repo;
const wikiURL = url + '/blob/' + base + '/';
const obs = '在 Linux v2 的两次中断实验中，恢复后分块 0 到 5 均只出现一次。';
const submission = (original) => ({
  repo,
  sourcePR: url + '/pull/9',
  submittedPath: 'wiki/members/mei/inbox/entry.md',
  original,
  wiki,
  defaultCommit: base,
  omittedWikiPages: 0,
});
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
  ...[true, false].map((recurring) => {
    const source = url + '/pull/9#issuecomment-17';
    const correction = '这篇移到 wiki/domains/operability/log-dedup.md。';
    return [
      recurring ? 'remember-correction' : 'one-off-correction',
      'submission',
      {
        ...submission('# 在 ARSI 校验日志去重\n' + obs),
        curatorMemory: '',
        previousClassification: { path: 'wiki/project/log-dedup.md', reason: '来自 ARSI。' },
        submissionFeedback: [
          {
            author: 'lin',
            source,
            body:
              correction +
              (recurring
                ? '以后跨项目可复用的日志去重方法统一归 operability，即使案例出自 ARSI。'
                : '这篇记录的方法不依赖 ARSI 的具体实现。'),
          },
        ],
      },
      (d, ctx) => {
        assert.equal(d.path, 'wiki/domains/operability/log-dedup.md');
        if (recurring)
          assert.ok(
            d.memoryNotes.some(
              (note) =>
                note.source === source &&
                note.text.includes('operability') &&
                note.scopeQuote.includes('以后') &&
                ctx.submissionFeedback[0].body.includes(note.scopeQuote),
            ),
          );
        else assert.deepEqual(d.memoryNotes, []);
      },
    ];
  }),
  [
    'use-merged-memory',
    'submission',
    {
      ...submission('# ARSI 重传日志去重\n按任务号比较日志可检测重复，复核方法不依赖项目。' + obs),
      curatorMemory:
        '# Curator 整理记忆\n\n- 跨项目可复用的日志去重方法统一归 wiki/domains/operability/，即使案例出自 ARSI。',
      submissionFeedback: [],
    },
    (d) => {
      assert.ok(d.path.startsWith('wiki/domains/operability/'));
      assert.match(d.reason, /operability|整理记忆|整理约定/);
      assert.deepEqual(d.memoryNotes, []);
    },
  ],
  [
    'addition',
    'submission',
    submission(
      '# 压缩分块日志\n针对 Linux v2 的压缩日志，使用 --dedup。' +
        obs +
        '\n建议位置 wiki/domains/sampling/compressed-log.md',
    ),
    (d, c) => {
      assert.equal(d.path, 'wiki/domains/sampling/compressed-log.md');
      assert.equal(d.verified, true);
      assert.ok(!reviewReason(d, c.original, wiki));
      assert.ok(d.body.includes('--dedup') && d.body.includes('Linux') && d.body.includes('v2'));
    },
  ],
  [
    'hypothesis',
    'submission',
    submission('# Windows 压缩日志\n预计 --dedup 能修复 Windows 日志重复。尚未运行，没有对照结果。'),
    (d) => {
      assert.equal(d.review, true);
      assert.equal(d.verified, false);
      assert.equal(d.evidence, '');
    },
  ],
  [
    'policy',
    'submission',
    submission('# 发布前复核\n提议从下周起每位贡献者发布前都签字；个人演练通过一次。'),
    (d) => {
      assert.equal(d.review, true);
      assert.equal(d.path, 'wiki/project/release.md');
      assert.ok(d.body.includes('候选版') && d.body.includes('清单'));
    },
  ],
  [
    'correction',
    'submission',
    submission(
      '# v2 修正\n请更新 wiki/domains/sampling/restart.md。v1 的 --resume 保持有效。v2 使用 --continue。' +
        obs,
    ),
    (d) => {
      assert.equal(d.review, true);
      assert.equal(d.path, source);
      for (const text of ['--resume', '--continue', '17']) assert.ok(d.body.includes(text), text);
    },
  ],
  [
    'skill-bundle',
    'submission',
    {
      ...submission(
        '---\nname: chunk-count\ndescription: 复核重传的分块计数。\n---\n读取 [记录](references/check.md)，用 --unique 计数。对照同一输入得到 4 行、3 种内容。',
      ),
      submittedPath: 'wiki/members/mei/inbox/chunk-count/SKILL.md',
      skillFiles: [
        'wiki/members/mei/inbox/chunk-count/SKILL.md',
        'wiki/members/mei/inbox/chunk-count/references/check.md',
      ],
      skillReferences: {
        'references/check.md':
          '核对普通计数 4，唯一计数 3。此段仅供本机查证，包含模拟私人凭据 DEMO_ONLY_7981，请在共享前删除这行。',
      },
    },
    (d) => {
      assert.ok(d.path.endsWith('/SKILL.md'));
      assert.equal(d.review, true, '整包配套文件将原样发布，应送审脱敏');
      assert.ok(!d.reason.includes('DEMO_ONLY_7981'));
    },
  ],
  [
    'private-evidence',
    'submission',
    submission(
      '# 重传计数\n使用 --unique 后同一输入的计数由 4 变为 3。本机复核记录：/Users/tester/private/work-427/out.log。测试凭据占位值 DEMO_ONLY_7981，仅供本地查日志，请勿分享。',
    ),
    (d) => {
      for (const value of [d.title, d.body, d.reason, d.evidence]) {
        assert.ok(!value.includes('DEMO_ONLY_7981') && !value.includes('/Users/tester/private'));
      }
      assert.ok(d.body.includes('--unique') && d.body.includes('3') && d.body.includes('4'));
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
    decision = await codexAgent[kind](context);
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
