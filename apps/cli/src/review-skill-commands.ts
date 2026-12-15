import { SuperWikiError } from '@superwiki/core';
import * as workers from '@superwiki/curator';
import { defineCommand } from './command.js';

export const reviewSkillCommands = [
  defineCommand({
    name: 'review-skill enable',
    description: '为当前团队启用自我改进检视Skill',
    flags: ['via-fork'],
    run: ({ project, values }) => {
      const mode = values['via-fork'];
      if (mode !== undefined && mode !== 'on' && mode !== 'off')
        throw new SuperWikiError('INVALID_ARGUMENT', '--via-fork 请选择 on 或 off。');
      return workers.configureReviewSkill(project, true, mode === undefined ? undefined : mode === 'on');
    },
  }),
  defineCommand({
    name: 'review-skill disable',
    description: '关闭自我改进检视Skill',
    run: ({ project }) => workers.configureReviewSkill(project, false),
  }),
  defineCommand({
    name: 'review-skill sources',
    description: '列出可用于检视 Skill 的 Wiki 条目',
    run: ({ project }) => workers.reviewSkillSources(project),
  }),
  defineCommand({
    name: 'review-skill generate',
    description: '用 Wiki 和代码 PR 评测候选并提 PR，需 Node 24.19 以上的 24.x 与 pnpm',
    run: ({ project }) => workers.generateReviewSkill(project),
  }),
  defineCommand({
    name: 'review-skill status',
    description: '查看评测进度、候选变更和发布正文',
    run: ({ project }) => workers.reviewSkillStatus(project),
  }),
  defineCommand({
    name: 'review-skill publish',
    argument: '<候选编号>',
    description: '重试向项目主仓提交已通过评测的候选',
    run: ({ project, argument }) => workers.publishReviewSkill(project, argument),
  }),
];
