export function githubUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port)
    throw Error('只可从工作台打开 GitHub HTTPS 链接。');
  return url.toString();
}
