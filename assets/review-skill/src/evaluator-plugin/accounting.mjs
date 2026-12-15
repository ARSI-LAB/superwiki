import { AsyncLocalStorage } from 'node:async_hooks';
import { codexJson } from '../codex.mjs';

// The SDK local scheduler executes the Cordis plugins in this process.
const evaluationScope = new AsyncLocalStorage();

export function withAccounting(context, run) {
  return evaluationScope.run(context, run);
}

export function modelCall(requireAccounting) {
  return async (options) => {
    const context = evaluationScope.getStore();
    if (requireAccounting && !context)
      throw Error('Missing RSI model-call accounting context');
    if (context) await context.charge('modelCalls', 1);
    return codexJson(options);
  };
}
