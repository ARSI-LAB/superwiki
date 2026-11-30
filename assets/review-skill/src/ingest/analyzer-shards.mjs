export const analyzerShardTarget = 100_000;
export const noteShardPattern =
  '^wiki/[a-f0-9]{64}(?:#part-[1-9][0-9]*)?$';
const noteShard = new RegExp(noteShardPattern);

// Keep the header with the first observation and every separator with its text.
// A single observation can exceed the packing target and still stays intact.
function splitNote(source) {
  if (source.text.length <= analyzerShardTarget || !noteShard.test(source.id))
    return [source];
  const [header, first, ...rest] = source.text.split(/(?<=\n\n)(?=## )/u);
  if (!rest.length) return [source];
  let text = header + first;
  const parts = [];
  for (const entry of rest) {
    if (text.length + entry.length > analyzerShardTarget) {
      parts.push(text);
      text = '';
    }
    text += entry;
  }
  parts.push(text);
  return parts.map((text, index) => ({
    id: source.id + '#part-' + (index + 1),
    text,
  }));
}

export function analyzerShards(sources) {
  const shards = sources.flatMap(splitNote);
  if (new Set(shards.map((shard) => shard.id)).size !== shards.length)
    throw Error('Duplicate Analyzer shard identity.');
  return shards;
}
