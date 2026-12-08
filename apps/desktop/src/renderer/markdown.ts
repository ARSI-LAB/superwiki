import MarkdownIt from 'markdown-it';
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.renderer.rules.image = (tokens, i, _options, env) => {
  const token = tokens[i]!,
    src = token.attrGet('src') ?? '',
    alt = token.content;
  if (!env?.attachments) return md.utils.escapeHtml(alt);
  return (
    '<a data-image="" href="' +
    md.utils.escapeHtml(src) +
    '">' +
    md.utils.escapeHtml(alt || src.split('/').at(-1) || '图片') +
    '</a>'
  );
};
for (const type of ['heading_open', 'heading_close']) {
  md.renderer.rules[type] = (tokens, i, options, _env, renderer) => {
    tokens[i].tag = 'h' + Math.min(6, Number(tokens[i].tag.slice(1)) + 1);
    return renderer.renderToken(tokens, i, options);
  };
}
export function markdown(body: string, attachments = false) {
  return md.render(body, { attachments });
}
