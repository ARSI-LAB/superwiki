import { existsSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAgentProject, proposerContract } from 'arsi';
import { git } from '../ingest/common.mjs';
import { validateSkill } from './application-skill/index.mjs';

const skill = fileURLToPath(new URL('./fc-superwiki-review/', import.meta.url));

export const editorDefinition = {
  id: 'proposer.team-review',
  contract: proposerContract,
  configSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['agentRef'],
    properties: { agentRef: { type: 'string', minLength: 1 } },
  },
  async create(config, services) {
    return {
      async execute(input, context) {
        const parent = await context.readCandidate(input.parent);
        const docs = validateSkill(await context.artifacts.readJson(parent.artifactRef));
        const { learningEvidence, ...metadata } = input.observations;
        const files = Object.fromEntries([...docs].map(([path, body]) => ['candidate/' + path, body]));
        files['context.json'] = JSON.stringify(metadata);
        for (const [i, source] of learningEvidence.entries())
          files['evidence/' + (i + 1) + '.txt'] = source.id + '\n\n' + source.text;
        const goal = 'Use $fc-superwiki-review. ' + input.goal;
        const cwd = await prepareAgentProject(context, goal, files, [skill], []);
        const directory = join(cwd, 'candidate');
        if (!existsSync(join(directory, '.git'))) {
          await git(directory, [
            'init',
            '--quiet',
            '--template=',
            '--separate-git-dir=' + join(cwd, '.candidate-git'),
          ]);
          await git(directory, ['config', 'user.name', 'SuperWiki']);
          await git(directory, ['config', 'user.email', 'superwiki@users.noreply.github.com']);
          await git(directory, ['add', '--', '.']);
          await git(directory, ['commit', '--quiet', '-m', 'Current review Skill']);
        }
        const { summary } = await context.invokeAgent(config.agentRef, {
          cwd,
          goal,
          outputSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['summary'],
            properties: { summary: { type: 'string' } },
          },
        });
        if (!(await lstat(directory)).isDirectory()) throw Error('Expected a candidate Skill directory');
        const artifact = await context.artifacts.capture(directory);
        const edit = await services.workspaces.create(artifact, parent.ref);
        try {
          const result = await context.application({
            action: 'commit',
            parentCandidateRef: parent.ref,
            editRef: edit.ref,
            ...(input.editConstraints && { editConstraints: input.editConstraints }),
          });
          if (result.action !== 'commit') throw Error('Missing candidate commit receipt');
          return {
            status: result.status,
            candidateRef: result.candidateRef,
            diffRef: result.diffRef,
            rationale: summary,
          };
        } finally {
          await services.workspaces.release(edit.ref);
        }
      },
      async dispose() {},
    };
  },
};
