import path from 'node:path';

// Two rules for project text that may leave this machine. A file whose purpose is to hold
// credentials is refused. Everywhere else, only the secret values are hidden.

const SECRET_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.codex', '.kube', '.docker', '.azure', '.gcloud', '.git']);
const SECRET_PAIRS = new Set(['.config/gh', '.config/gcloud', '.config/op']);
const SECRET_FILES = new Set(['.netrc', '_netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass', '.envrc', '.htpasswd', '.my.cnf', '.boto', '.s3cfg',
  '.terraformrc', '.dockercfg', '.vault-token', 'kubeconfig', '.kubeconfig', 'kaggle.json', 'credentials', '.credentials', 'secrets.py',
  'token', '.token', 'token.json', 'token.pickle', 'token.txt', '.mcp.json', 'mcp.json', 'mcp_config.json', '.claude.json', 'claude_desktop_config.json']);

// Takes an absolute path, so a credential folder is recognised when it is the project itself.
export function isSecretDirectory(directory) {
  const segments = directory.split(path.sep).map(segment => segment.toLowerCase());
  // Codex keeps ordinary checkouts here. Only the first pair is exempt, not a .codex inside a checkout.
  const worktrees = segments.findIndex((segment, index) => segment === '.codex' && segments[index + 1] === 'worktrees');
  if (worktrees !== -1) segments.splice(worktrees, 2);
  return segments.some((segment, index) => SECRET_SEGMENTS.has(segment) || SECRET_PAIRS.has(segment + '/' + segments[index + 1]));
}

export function isSecretFile(target) {
  if (isSecretDirectory(target) || /[\\/]\.claude[\\/]settings(\.local)?\.json$/i.test(target)) return true;
  // Browsers name a repeated download "kaggle (1).json".
  const name = path.basename(target).toLowerCase().replace(/ \(\d+\)(?=\.|$)/, '');
  if (/[._-](example|sample|template)$/.test(name)) return false;
  if (SECRET_FILES.has(name) || /^id_(rsa|dsa|ed25519|ecdsa)/.test(name) || /\.(pem|key|p12|pfx|jks|keystore|ppk|tfvars|tfstate|tfstate\.backup)$/.test(name)) return true;
  if (/^client_secrets?([._-].*)?\.json$/.test(name) || /firebase-adminsdk.*\.json$/.test(name)) return true;
  if (/(^|[._-])(secrets?|credentials?)\.(json|ya?ml|toml|ini|env|txt|xml|properties|conf)$/.test(name) || /^service[-_]?account.*\.json$/.test(name)) return true;
  return /^\.env([._-]|$)/.test(name) || name.endsWith('.env') || /^env\.(local|dev|development|prod|production|staging|test)$/.test(name);
}

// A downloaded service account key has an arbitrary name. The key itself must follow the marker,
// so code and documents that only mention one stay readable.
export const hasPrivateKey = text => /-----BEGIN (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,300}?[A-Za-z0-9+/]{60}/.test(text);

// Formats their issuers document. Repetition is bounded where a failed match could rescan the text.
const TOKENS = new RegExp('\\b(?:' + [
  'sk-(?:ant|proj|svcacct|admin|or)-[\\w-]{20,}', 'sk-[A-Za-z0-9]{32,}', // Anthropic, OpenAI, OpenRouter
  'gh[pousr]_[A-Za-z0-9]{30,}', 'github_pat_\\w{30,}', 'glpat-[\\w-]{20,}',
  'AIza[\\w-]{35}', 'GOCSPX-[\\w-]{20,}', 'ya29\\.[\\w-]{20,}', '1//0[\\w-]{30,}', // Google
  'hf_[A-Za-z0-9]{30,}', '(?:AKIA|ASIA)[A-Z0-9]{16}\\b', 'xox[abeoprs]-[\\w-]{10,}', '[rs]k_live_[A-Za-z0-9]{20,}',
  'npm_[A-Za-z0-9]{36}', 'pypi-[\\w-]{50,}', 'eyJ[\\w-]{10,1000}\\.eyJ[\\w-]{10,8000}\\.[\\w-]{10,}', // JWT
].join('|') + ')', 'g');

const MARK = '[đã ẩn bí mật]';

// Text that stands for a secret instead of being one: a template, a type, or the name of a secret.
const isReference = value => value.includes(MARK) ||
  /\$\{[^}]*\}|\{\{|\{[\w.]+\}|^\$[A-Z_][A-Z0-9_]*$|^<[^<>]*>$|^%(?:\(\w+\))?s$|^[*.x]+$/.test(value) ||
  /^(?:your|insert|enter|replace|change)(?:[_-]|me$)/i.test(value) ||
  /^(?:str|string|text|bytes|any|none|null|true|false|required|optional|hidden)$/i.test(value) ||
  (/^\$?[a-z][a-z_ .-]*$/i.test(value) && /pass|pwd|secret|token|key|credential/i.test(value));

// People choose passwords, so any other literal counts as one. A path is the usual exception.
const isPassword = value => !isReference(value) && !/^(?:~|\.{0,2})\//.test(value);

// Generated keys mix digits and letters. Hexadecimal has few symbols, so its entropy says little.
function isRandom(value) {
  if (value.length < 16 || /\s/.test(value) || !/\d/.test(value) || !/[a-z]/i.test(value) || isReference(value)) return false;
  if (/^[0-9a-f]+$/i.test(value)) return true;
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) || 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) entropy -= count / value.length * Math.log2(count / value.length);
  return entropy >= Math.min(3.5, 0.8 * Math.log2(value.length));
}

// "key" alone names many harmless things, so only a long unbroken value counts.
const isLongKey = value => /^[\w=+-]{24,}$/.test(value) && isRandom(value);
// An unquoted value in code: snake_case, CONSTANT_CASE, or a class such as Ed25519PrivateKey.
const isIdentifier = value => /^(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z]\w*(?:Key|Token|Secret|Type)s?)$/.test(value);

const PASSWORD = '(?:password|passwd|passphrase|pwd|(?<=_)pass)';
const NAMES = [
  [PASSWORD, isPassword],
  ['(?:secret|token|(?:api|access|secret|private|encryption|auth|account)[_-]?key)', isRandom],
  ['(?:(?<![\\w.-])|_)key', isLongKey],
];
// The name may be quoted or a subscript, and Python may annotate it with str.
const ASSIGN = String.raw`(?:\\?["'])?\]?[ \t]{0,8}(?::[ \t]{0,4}str[ \t]{0,4}=|=>?|:)[ \t]{0,8}`;
const RULES = [
  [/(\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/'"]{0,200}:)([^\s@/'"]{3,300})(?=@)/gi, value => !isReference(value)],
  [/(\b(?:bearer|basic)[ \t]{1,4})([\w+/.=~-]{16,4096})/gi, isRandom],
  ...NAMES.flatMap(([name, accept]) => [
    // The closing quote is the opening one again. Inside notebook JSON both are written \".
    [new RegExp(String.raw`(${name}${ASSIGN}(?<quote>\\?["']))((?:(?!\k<quote>)(?:\\[^\n]|[^\n\\])){4,2048})(?=\k<quote>)`, 'gi'), accept],
    ...(name === PASSWORD ? [] : [[new RegExp(String.raw`(${name}${ASSIGN}(?!=))([\w+/=-]{16,2048})(?=[\s,;&]|$)`, 'gi'), value => !isIdentifier(value) && accept(value)]]),
  ]),
  // An unquoted password is a literal only in configuration: alone on its line, and not an expression.
  // A final semicolon ends a statement in code, so it is not part of the value.
  [new RegExp(String.raw`^([ \t]*(?:(?:export|set|env|-)[ \t]+)?["']?[\w.-]{0,80}${PASSWORD}["']?[ \t]{0,8}(?::[ \t]{1,8}|=[ \t]{0,8}))(?![=>"'!|&#])(\S{4,512}?)(?=;?(?:[ \t]*$|[ \t]+[#;/]))`, 'gim'),
    value => isPassword(value) && /[^a-z_.-]/i.test(value) && !/^\d{1,5}$|[,)\]}:]$|^[a-z_][\w.]*[([]|^[a-z_]\w*(?:\.\w+)+$/i.test(value)],
];

export function redactSecrets(text) {
  let count = 0;
  const hide = () => { count++; return MARK; };
  let result = text.replace(TOKENS, hide);
  for (const [pattern, accept] of RULES) {
    result = result.replace(pattern, (source, before, ...groups) => {
      // The value is the last group before the offset.
      const value = groups[groups.findIndex(group => typeof group === 'number') - 1];
      return accept(value) ? before + hide() : source;
    });
  }
  return { text: result, count };
}
