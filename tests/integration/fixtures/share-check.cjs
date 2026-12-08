#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');

const args = process.argv.slice(2);
if (args.includes('mcp')) {
  console.log('[]');
} else {
  const schema = JSON.parse(readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
  if (schema.properties?.safe?.type !== 'boolean') throw Error('预期执行分享前检查');
  const prompt = readFileSync(0, 'utf8');
  if (!prompt.includes('临时项目回放检查通过')) throw Error('待检查材料缺少本次会话的经验');
  const safe = !prompt.includes('模拟敏感内容');
  writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ safe }));
}
