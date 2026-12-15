// Apply before truncation so cutting a credential cannot leave a readable fragment.
const privateKey = /-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi;
const secrets = [
  privateKey,
  /\b(?:sk-(?:proj-|admin-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{10,})\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
];

export function hasKnownCredential(text: string) {
  return secrets.some((pattern) => text.search(pattern) !== -1);
}
const authorizationValue = /\b(?:bearer|basic)[ \t]+[A-Za-z0-9+/_.=-]{5,}/gi;
const chineseCredential = /(?:密码|口令|密钥)\s*(?:是|为|[：:=])\s*[^\s，。；、]+/g;
const privateText = [
  chineseCredential,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\b[\w.-]+\.(?:huawei\.com|internal|intranet|corp)\b/gi,
  /\bq\d{8,}\b/gi,
  /(?:file:\/\/|\b[A-Za-z]:[\\/]|\\\\[\w.?-]+\\|~[\\/]|\/(?:Users|home|root|mnt|private|tmp)\/)[^\s"'<>|\x60)\]]*/gi,
  /data:(?:image|audio|application)\/[^\s,]+,[A-Za-z0-9+/=\r\n]+/gi,
];
const credentialField =
  /(?:api[_-]?key|access[_-]?key|(?:access|refresh|id)[_-]?token|client[_-]?secret|token|password|passwd|secret|authorization|cookie)/;
const credentialName = new RegExp(/(?:[\w.-]*[_-])?/.source + credentialField.source);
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
// These values can span multiple fields or contain a URL themselves. Mask
// the entire value before splitting out ordinary diagnostic links.
const cookieHeader = /^([ \t]*(?:[<>*+-][ \t]*|\[[^\]\r\n]+\][ \t]+)?(?:set-)?cookie:[ \t]*)([^\r\n]+)/gim;
const cookieOption = new RegExp('(--cookie(?:=|[ \\t]+))(' + shellValue.source + ')', 'gi');
const urlCredential = new RegExp(
  /(?<![\w?&#-])/.source +
    '(--' +
    credentialName.source +
    /(?:=|[ \t]+)/.source +
    '|' +
    assignment +
    ')' +
    /(?=["']?[a-z][a-z\d+.-]*:\/\/)/.source +
    /("(?:\\.|[^"\\\r\n])*(?:"|$)|'[^'\r\n]*(?:'|$)|(?:\\.|&(?!&)|[^\s"'\\;&|<>])+)/.source,
  'gim',
);
const urlText =
  /(\b(?:https?|ssh|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/(?:\[[\da-f:.]+\]|[^\s"'<>|\x60)\[\]])+)/gi;
const secretKey = new RegExp(
  '^(?:.*[_-])?(?:' + credentialField.source + '|credential|private[_-]?key|signature|sig)$',
  'i',
);
const urlSecretKey = /^(?:key|auth)$/i;
export const maskedSecret = '[REDACTED_SECRET]';
const encodedMask = encodeURIComponent(maskedSecret);

function maskedValue(value: string) {
  return value === maskedSecret || value === encodedMask || value === '[redacted]';
}

function redactParameters(params: URLSearchParams) {
  let changed = false;
  const safe = new URLSearchParams();
  for (const [key, value] of params) {
    if ((secretKey.test(key) || urlSecretKey.test(key)) && value && !maskedValue(value)) {
      safe.append(key, maskedSecret);
      changed = true;
    } else safe.append(key, value);
  }
  return changed ? safe.toString() : undefined;
}

function redactUrlCredentials(value: string, knownKey: string) {
  let safe = value;
  for (const pattern of secrets) safe = safe.replace(pattern, () => encodedMask);
  if (knownKey) {
    for (const key of new Set([knownKey, encodeURIComponent(knownKey)]))
      safe = safe.replaceAll(key, () => encodedMask);
  }
  const escapedAmpersand = safe.includes('&amp;');
  const url = URL.parse(escapedAmpersand ? safe.replaceAll('&amp;', '&') : safe);
  // Multi-host database URIs can have valid user info but fail WHATWG URL parsing.
  if (!url) return redactFields(safe.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/i, '$1'), knownKey);
  const query = redactParameters(url.searchParams);
  const fragment = redactParameters(new URLSearchParams(url.hash.slice(1)));
  if (!url.username && !url.password && query === undefined && fragment === undefined) return safe;
  url.username = '';
  url.password = '';
  if (query !== undefined) url.search = query;
  if (fragment !== undefined) url.hash = fragment;
  return escapedAmpersand ? url.href.replaceAll('&', '&amp;') : url.href;
}

function maskField(match: string, name: string, value: string) {
  const quote = /^["']/.test(value) && value.at(-1) === value[0] ? value[0]! : '';
  const suffix = quote ? '' : (value.match(/[`),，。；、]+$/)?.[0] ?? '');
  const content = quote ? value.slice(1, -1) : value.slice(0, value.length - suffix.length);
  return maskedValue(content.trimEnd()) ? match : name + quote + maskedSecret + quote + suffix;
}

function redactFields(text: string, knownKey: string) {
  let safe = text
    .replace(/\bBearer[ \t]+[A-Za-z0-9._~+/-]{16,}=*/gi, 'Bearer ' + maskedSecret)
    .replace(/\bBasic[ \t]+([A-Za-z0-9+/]{4,}={0,2})/gi, (match, value: string) =>
      Buffer.from(value, 'base64').includes(':') ? 'Basic ' + maskedSecret : match,
    );
  for (const pattern of secrets) safe = safe.replace(pattern, maskedSecret);
  if (knownKey) safe = safe.replaceAll(knownKey, () => maskedSecret);
  safe = safe.replace(chineseCredential, (value) => (value.endsWith(maskedSecret) ? value : maskedSecret));
  for (const pattern of loggedCredentials) safe = safe.replace(pattern, maskField);
  return safe;
}

// Experience text keeps diagnostic details such as addresses, paths and ordinary URL parameters.
export function redactExperienceText(text: string, knownKey = '') {
  return text
    .replace(privateKey, maskedSecret)
    .replace(cookieHeader, maskField)
    .replace(quotedHeader, (match, quote: string, name: string) =>
      maskedValue(match.slice(quote.length + name.length, -1).trimEnd())
        ? match
        : quote + name + maskedSecret + quote,
    )
    .replace(urlCredential, maskField)
    .replace(cookieOption, maskField)
    .split(urlText)
    .map((part, index) => (index % 2 ? redactUrlCredentials(part, knownKey) : redactFields(part, knownKey)))
    .join('')
    .replace(/\0/g, '');
}

export function redact(text: string, { keepCredentialNames = false } = {}) {
  const hideCredential = keepCredentialNames ? maskField : () => '[redacted]';
  let safe = text
    .replace(privateKey, '[redacted]')
    .replace(cookieHeader, '$1[redacted]')
    .replace(quotedHeader, keepCredentialNames ? '$1$2[redacted]$1' : '$1[redacted]$1')
    .replace(urlCredential, hideCredential)
    .replace(cookieOption, hideCredential)
    .replace(urlText, (value) => {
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
  safe = safe.replace(authorizationValue, '[redacted]');
  if (keepCredentialNames) {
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
    return redactExperienceText(value);
  }
  if (Array.isArray(value)) return value.map((v) => safeValue(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        redactExperienceText(key),
        secretKey.test(key) ? maskedSecret : safeValue(v, depth + 1),
      ]),
    );
  }
  return value;
}
