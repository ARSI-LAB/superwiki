import { fileURLToPath } from 'node:url';
import { applicationDefinition } from './application-skill/index.mjs';
import { editorDefinition } from './review-editor.mjs';
import { evaluatorDefinition } from './evaluator-pr-review/index.mjs';
import { selectorDefinition } from './selector-non-regression/index.mjs';

export const pluginDirectory = import.meta.dirname;
export const policyPath = fileURLToPath(new URL('./policies/cc-memory/policy.yaml', import.meta.url));

export function register(registry) {
  for (const definition of [applicationDefinition, editorDefinition, evaluatorDefinition, selectorDefinition])
    registry.registerOperation(definition);
  registry.registerPolicy('policy.cc-memory', policyPath);
}
