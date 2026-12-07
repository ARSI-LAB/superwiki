// Apply before truncation so cutting a credential cannot leave a readable fragment.
const secrets = [
  /-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi,
  /\b(?:sk-(?:proj-|admin-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{10,})\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\b(?:bearer|basic)[ \t]+[A-Za-z0-9+/_.=-]{5,}/gi,
];
const privateText = [
  /(?:密码|口令|密钥)\s*(?:是|为|[：:=])\s*[^\s，。；、]+/g,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\b[\w.-]+\.(?:huawei\.com|internal|intranet|corp)\b/gi,
  /\bq\d{8,}\b/gi,
  /(?:file:\/\/|\b[A-Za-z]:[\\/]|\\\\[\w.?-]+\\|~[\\/]|\/(?:Users|home|root|mnt|private|tmp)\/)[^\s"'<>|\x60)\]]*/gi,
  /data:(?:image|audio|application)\/[^\s,]+,[A-Za-z0-9+/=\r\n]+/gi,
];
const credentialName =
  /(?:[\w.-]*[_-])?(?:api[_-]?key|access[_-]?key|access[_-]?token|token|password|passwd|secret|authorization|cookie)/;
const assignment = credentialName.source + /["']?\s*[:=]\s*/.source;
const originalAssignment = new RegExp(assignment + /(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/.source, 'gi');
// HTTP headers can hold several credentials in a single quoted shell argument.
const quotedHeader =
  /(["'])((?:(?:proxy-)?authorization|(?:set-)?cookie):[ \t]*)(?:\\[^\r\n]|(?!\1)[^\r\n\\])*\1/gi;
const shellValue = /(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|<>])+|"[^"]*$|'[^']*$/;
const fieldValue =
  /(?:bearer|basic)[ \t]+[^\s,;}"'&|<>]+|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|(?:\\[\s\S]|[^\s,;}"'\\&|<>])+/;
const loggedCredentials = [
  ['--' + credentialName.source + /(?:=|[ \t]+)/.source, shellValue.source],
  ['\\b' + credentialName.source + '=', shellValue.source],
  [assignment, fieldValue.source],
].map(([label, value]) => new RegExp('(' + label + ')(' + value + ')', 'gi'));

export function redact(text: string, { keepCredentialNames = false } = {}) {
  let safe = text.replace(/\b(https?|ssh):\/\/[^\s"'<>|\x60)\]]+/gi, (value) => {
    const url = URL.parse(value);
    if (!url) return '[redacted]';
    const safeAnchor =
      url.hostname === 'github.com' &&
      /^#(?:L\d+(?:-L\d+)?|issuecomment-\d+|discussion_r\d+)$/.test(url.hash);
    if (!url.username && !url.password && !url.search && (!url.hash || safeAnchor)) return value;
    url.username = '';
    url.password = '';
    url.search = '';
    if (!safeAnchor) url.hash = '';
    return url.href;
  });
  for (const pattern of secrets) safe = safe.replace(pattern, '[redacted]');
  if (keepCredentialNames) {
    safe = safe.replace(quotedHeader, '$1$2[redacted]$1');
    for (const pattern of loggedCredentials)
      safe = safe.replace(pattern, (_match, name: string, value: string) => {
        const quote = /^["']/.test(value) && value.at(-1) === value[0] ? value[0] : '';
        return name + quote + '[redacted]' + quote;
      });
  } else {
    safe = safe
      .replace(
        /(?:--(?:api[-_]?key|token|password|secret)(?:=|\s+))(?:["'][^"'\r\n]*["']|[^\s;&]+)/gi,
        '[redacted]',
      )
      .replace(originalAssignment, '[redacted]');
  }
  for (const pattern of privateText) safe = safe.replace(pattern, '[redacted]');
  return safe.replace(/\0/g, '');
}

// Credential-reading commands can return unlabelled secrets. Suppress their entire tool result.
export function privateCall(text: string) {
  return (
    /(?:^|[\\/\s"'\x60])(?:\.env(?:\.[\w-]+)?|auth\.json|credentials(?:\.json)?|id_(?:rsa|ed25519)|[^\s\\/"']*(?:api[_-]?key|私钥|密钥)[^\s\\/"']*\.(?:txt|pem|json))(?=$|[\\/\s"'\x60;)])/i.test(
      text,
    ) ||
    /gh\s+auth\s+token|\bprintenv\b|Get-ChildItem\s+Env:|git\s+config\b[^\n]{0,160}(?:--list|--get-regexp)|(?:console\.log\(process\.env\)|(?:os\.)?environ\.items\(\))/i.test(
      text,
    )
  );
}
const secretKey =
  /^(?:.*[_-])?(?:api[_-]?key|authorization|password|passwd|secret|token|cookie|credential|private[_-]?key|signature)$/i;
export function safeValue(value: unknown, depth = 0): unknown {
  if (depth > 24) return '[omitted]';
  if (typeof value === 'string') {
    if (/^\s*[\[{]/.test(value)) {
      try {
        return JSON.stringify(safeValue(JSON.parse(value), depth + 1));
      } catch {
        /* plain text */
      }
    }
    return redact(value);
  }
  if (Array.isArray(value)) return value.map((v) => safeValue(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        redact(key),
        secretKey.test(key) ? '[redacted]' : safeValue(v, depth + 1),
      ]),
    );
  }
  return value;
}
