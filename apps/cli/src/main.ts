import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { init, join, sync, previewForPublish, publish, listActivity, binding, shareProfile } from '@superwiki/core'
import { configureMember, memberReply, memberStatus, requestMemberTask, curatorStatus, startCurator, runCurator } from '@superwiki/curator'

const usage = `SuperWiki · 项目团队知识库

  superwiki init <owner/repo>                 初始化一个空的团队 Wiki 仓库
  superwiki init <owner/repo> --update-cli    将团队首页的固定安装包更新为本机构建
  superwiki join <owner/repo>                 绑定当前代码项目，安装 Skill 并同步
  superwiki join <owner/repo> --read-only     仅接入知识快照和 Skill，无需确认个人账号
  superwiki sync                              刷新可检索的正式知识快照
  superwiki preview <文件或 Skill 目录>                查看目标仓库和将分享的原文
  superwiki publish <文件或 Skill 目录>                确认将指定版本发布为投稿 PR
  superwiki share-profile                     确认分享本地个人首页并创建 PR
  superwiki activity                          查看投稿和分派给我的 Bounty
  superwiki assistant enable|disable|status    开关或查看当前项目助手
  superwiki assistant configure               配置 --review-enabled on|off --frequency weekdays|daily|manual --time HH:MM
                                              --bounty-enabled on|off --bounty-mode poll|webhook|off --poll-minutes N --port N
                                              Webhook 密钥从 SUPERWIKI_MEMBER_WEBHOOK_SECRET 读取
  superwiki assistant reply --issue N --revision 版本 --body-file 文件
                                              确认发送预览后的 Bounty 回复
  superwiki assistant review|scan             单次整理经验或检查 Bounty（无需开启常驻助手）
  superwiki curator run [--repo owner/repo]   启动本机独立 Curator
  superwiki curator status [--repo owner/repo]
  superwiki curator run --once --repo owner/repo

  --project <目录>  选择成员的代码项目（默认当前目录）
  --json            结构化输出，失败时错误写入 stderr
  --help            显示帮助`

type Result = Record<string, unknown>
function optionSwitch(value: string | undefined, flag: string) {
  if (value === undefined) return;
  if (value === 'on' || value === 'off') return value === 'on';
  throw Error(flag + ' 请选择 on 或 off。')
}
function printable(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}
function human(command: string, value: unknown): string {
  const result = value as Result
  switch (command) {
    case 'init': return `团队知识库已初始化 · ${result.repo}\n\n成员接入说明\n${result.prompt}`
    case 'join': {
      const snapshot = result.snapshot as Result
      return `已加入 ${result.repo}\n项目  ${result.projectDir}${result.memberDir ? '\n个人目录  ' + result.memberDir : ''}\nSkill  ${result.skillPath}\n知识版本  ${snapshot.commit}\n索引  ${snapshot.root}/index.md`
    }
    case 'share-profile': return '个人首页 PR · ' + result.url
    case 'sync': return `${result.stale ? '使用上次成功同步的知识快照' : '知识已同步'} · ${result.repo}\n版本  ${result.commit}\n目录  ${result.root}\n同步时间  ${result.syncedAt}`
    case 'preview': {
      const pr = result.pr as Result | undefined
      const details = pr ? '\nPR 标题  ' + pr.title + '\nPR 说明  ' + pr.body + '\n新增路径  ' + pr.path : ''
      return `目标仓库  ${result.repo}${details}\n草稿  ${result.id}\nSHA-256  ${result.hash}\n\n${result.files ? printable(result.files) : result.body}`
    }
    case 'publish': return `投稿 PR #${result.number} · ${result.repo}\n${result.url}`
    case 'activity': {
      const items = result.items as Result[]
      const lines = items.map(i => `· ${i.title}  [${i.state}]\n  ${i.next}\n  ${i.entryUrl ?? i.url ?? ''}`)
      return [result.stale ? '活动暂未刷新' : '项目活动', result.error, ...lines, items.length ? '' : '尚无活动记录'].filter(Boolean).join('\n')
    }
    case 'curator': return [`Curator · ${result.repo ?? ''}`, result.running ? `运行中 · PID ${result.pid}` : '本轮已结束或进程未启动', result.lastError, result.logFile].filter(Boolean).join('\n')
    default: return printable(result)
  }
}

export async function main(args: string[]): Promise<void> {
  const { values, positionals: words } = parseArgs({
    args, allowPositionals: true, options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      issue: { type: 'string' }, revision: { type: 'string' }, 'body-file': { type: 'string' },
      'review-enabled': { type: 'string' }, 'bounty-enabled': { type: 'string' },
      frequency: { type: 'string' }, time: { type: 'string' }, 'bounty-mode': { type: 'string' },
      'poll-minutes': { type: 'string' }, port: { type: 'string' },
      'read-only': { type: 'boolean' }, 'update-cli': { type: 'boolean' }, json: { type: 'boolean' }, project: { type: 'string' }, repo: { type: 'string' }, once: { type: 'boolean' }
    }
  })
  if (values.help || (!words.length && !values.version)) { console.log(usage); return }
  if (values.version) { console.log(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version); return }
  const [command, target, ...extra] = words
  const project = path.resolve(values.project ?? '.')
  if (extra.length) throw new Error('参数过多。使用 superwiki --help 查看用法。')
  if (command !== 'curator' && (values.once || values.repo)) throw new Error('--once 和 --repo 仅用于 curator。')
  if (values['update-cli'] && command !== 'init') throw new Error('--update-cli 仅用于 init。')
  if (values['read-only'] && command !== 'join') throw new Error('--read-only 仅用于 join。')
  let result: unknown
  switch (command) {
    case 'init': case 'join': case 'preview': case 'publish':
      if (!target) throw new Error(`缺少 ${command} 的${['init','join'].includes(command) ? '仓库地址' : '草稿文件'}。`)
      if (command === 'init') result = await init(target, values['update-cli'])
      if (command === 'join') result = await join(project, target, values['read-only'])
      if (command === 'preview') result = await previewForPublish(project, target)
      if (command === 'publish') result = await publish(project, target)
      break
    case 'share-profile':
      if (target) throw new Error('share-profile 不接受位置参数。')
      result = await shareProfile(project)
      break
    case 'sync': case 'activity':
      if (target) throw new Error(`${command} 不接受位置参数。`)
      result = command === 'sync' ? await sync(project) : await listActivity(project)
      break
    case 'assistant': {
      if (target === 'status') result = await memberStatus(project)
      else if (target === 'reply') {
        if (!values.issue || !values.revision || !values['body-file']) throw Error('请用 status 预览后指定 --issue、--revision 和 --body-file。')
        const number = Number(values.issue)
        await memberReply(project, number, values.revision, await readFile(values['body-file'], 'utf8'), 'send')
        result = { replied: number }
      } else if (target === 'review' || target === 'scan') {
        await requestMemberTask(project, target)
        result = { queued: target }
      } else if (target === 'enable' || target === 'disable' || target === 'configure') {
        result = await configureMember(project, target === 'configure' ? undefined : target === 'enable', {
          reviewEnabled: optionSwitch(values['review-enabled'], '--review-enabled'),
          bountyEnabled: optionSwitch(values['bounty-enabled'], '--bounty-enabled'),
          frequency: values.frequency as 'daily'|'weekdays'|'manual'|undefined, time: values.time,
          bountyMode: values['bounty-mode'] as 'poll'|'webhook'|'off'|undefined,
          pollMinutes: values['poll-minutes'] === undefined ? undefined : Number(values['poll-minutes']),
          port: values.port === undefined ? undefined : Number(values.port), secret: values['bounty-mode'] === 'webhook' ? process.env.SUPERWIKI_MEMBER_WEBHOOK_SECRET : undefined,
        })
      } else throw Error('请选择 assistant enable、disable、configure、status、review 或 scan。')
      break
    }
    case 'curator': {
      if (!['run','status'].includes(target) || (values.once && target !== 'run')) throw new Error('使用 curator run 或 curator status。')
      const repo = values.repo || (await binding(project)).repo
      if (target === 'status') result = await curatorStatus(repo)
      else if (values.once) {
        const status = await runCurator(repo, {once: true})
        if (status.lastError) throw new Error(status.lastError)
        result = status
      } else result = await startCurator(repo)
      break
    }
    default: throw new Error(`未知命令 ${command}。使用 superwiki --help 查看用法。`)
  }
  console.log(values.json ? JSON.stringify(result) : human(command, result))
}
