import { assistantCommands } from './assistant-commands.js';
import { curatorCommands } from './curator-commands.js';
import { projectCommands } from './project-commands.js';
import { reviewSkillCommands } from './review-skill-commands.js';

export const commands = [
  ...reviewSkillCommands,
  ...projectCommands,
  ...assistantCommands,
  ...curatorCommands,
];
