export function WikiDiff({ patch }: { patch: string }) {
  return (
    <pre className="wiki-diff">
      {patch.split('\n').map((line, i) => (
        <span
          key={i}
          className={
            line.startsWith('diff --git')
              ? 'file-head'
              : line.startsWith('@@')
                ? 'hunk'
                : line.startsWith('+')
                  ? 'added'
                  : line.startsWith('-')
                    ? 'removed'
                    : ''
          }
        >
          {line + '\n'}
        </span>
      ))}
    </pre>
  );
}
