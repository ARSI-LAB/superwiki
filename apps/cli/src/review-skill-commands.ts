import * as workers from '@superwiki/curator';
import { defineCommand } from './command.js';

export const reviewSkillCommands = [
  defineCommand({
    name: 'review-skill enable',
    description: '为当前团队启用自我改进检视Skill',
    run: ({ project }) => workers.configureReviewSkill(project, true),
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
    description: '结合 Wiki 条目与历史代码 PR 生成候选，评测通过后向项目主仓提 PR',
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
