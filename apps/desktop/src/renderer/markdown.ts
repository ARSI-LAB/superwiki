import MarkdownIt from 'markdown-it';
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i]?.content || '');
for (const type of ['heading_open', 'heading_close']) {
  md.renderer.rules[type] = (tokens, i, options, _env, renderer) => {
    tokens[i].tag = 'h' + Math.min(6, Number(tokens[i].tag.slice(1)) + 1);
    return renderer.renderToken(tokens, i, options);
  };
}
export function markdown(body: string) {
  return md.render(body);
}
