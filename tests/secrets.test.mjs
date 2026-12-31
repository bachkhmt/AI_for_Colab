import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { redactSecrets } from '../bridge/secrets.mjs';

// Built from parts so that no scanner mistakes this file for a leak.
const alnum = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0';
const hex = '0123456789abcdef0123456789abcdef';
const HIDDEN = '[đã ẩn bí mật]';

test('well-known tokens are hidden wherever they appear, the code around them stays', () => {
  const tokens = ['sk-' + 'ant-api03-' + alnum, 'sk-' + 'proj-' + alnum, 'sk-' + alnum, 'ghp' + '_' + alnum.slice(0, 36), 'github' + '_pat_' + alnum,
    'glpat' + '-' + alnum.slice(0, 20), 'AI' + 'za' + alnum.slice(0, 35), 'GOC' + 'SPX-' + alnum.slice(0, 28), 'ya' + '29.' + alnum, 'hf' + '_' + alnum.slice(0, 34),
    'AK' + 'IA' + 'ABCDEFGH12345678', 'xo' + 'xb-' + alnum, 'sk' + '_live_' + alnum, 'npm' + '_' + alnum.slice(0, 36),
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', alnum].join('.')];
  for (const token of tokens) {
    assert.deepEqual(redactSecrets(`client = Client(${JSON.stringify(token)})  # demo\n`), { text: `client = Client("${HIDDEN}")  # demo\n`, count: 1 }, token.slice(0, 8));
  }
});

test('values assigned to a secret name are hidden in code, JSON, YAML, notebooks and URLs', () => {
  const cases = [
    [`password = "hunter2"`, `password = "${HIDDEN}"`],
    [`DB_PASSWORD: 'p@ss,w0rd'`, `DB_PASSWORD: '${HIDDEN}'`],
    [`os.environ["KAGGLE_KEY"] = "${hex}"`, `os.environ["KAGGLE_KEY"] = "${HIDDEN}"`],
    [`{"username":"me","key":"${hex}"}`, `{"username":"me","key":"${HIDDEN}"}`],
    [`api_key: ${alnum}\nname: x`, `api_key: ${HIDDEN}\nname: x`],
    [`export MY_TOKEN=${alnum}`, `export MY_TOKEN=${HIDDEN}`],
    [`"source": ["API_KEY = \\"${alnum}\\"\\n"]`, `"source": ["API_KEY = \\"${HIDDEN}\\"\\n"]`],
    [`password: hunter2\nuser: me`, `password: ${HIDDEN}\nuser: me`],
    [`  db_password: 'correct horse battery'`, `  db_password: '${HIDDEN}'`],
    [`export DB_PASSWORD=Sup3r!pw`, `export DB_PASSWORD=${HIDDEN}`],
    [`DB_PASS=Sup3r!pw  # prod`, `DB_PASS=${HIDDEN}  # prod`],
    [`db.password=Sup3r;pw;`, `db.password=${HIDDEN};`],
    [`password = hunter2 ; note`, `password = ${HIDDEN} ; note`],
    [`password = "P@$$w0rd1"`, `password = "${HIDDEN}"`],
    [`password = "myS3cret!"`, `password = "${HIDDEN}"`],
    [`password = "it's\\"1"`, `password = "${HIDDEN}"`],
    [`passphrase = "letmein"`, `passphrase = "${HIDDEN}"`],
    [`wandb.login(key="${hex}89abcdef")`, `wandb.login(key="${HIDDEN}")`],
    [`headers = {"Authorization": "Bearer ${alnum}"}`, `headers = {"Authorization": "Bearer ${HIDDEN}"}`],
    [`dsn = "postgres://u:p%40ss@host/db"`, `dsn = "postgres://u:${HIDDEN}@host/db"`],
    [`url = "postgres://admin:s3cret@db.example/app"`, `url = "postgres://admin:${HIDDEN}@db.example/app"`],
  ];
  for (const [input, expected] of cases) assert.deepEqual(redactSecrets(input), { text: expected, count: 1 }, input);
});

test('generated keys are hidden whatever characters they happen to contain', () => {
  // Digests give the same uneven keys on every run.
  const bytes = (index, name) => createHash('sha256').update(name + index).digest();
  const django = 'abcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*(-_=+)';
  const shapes = {
    'Kaggle': index => [`{"username":"me","key":"`, bytes(index, 'k').toString('hex').slice(0, 32), `"}`],
    'bare hex': index => ['API_KEY=', bytes(index, 'b').toString('hex').slice(0, 32), ''],
    'Django': index => ["SECRET_KEY = '", [...Buffer.concat([bytes(index, 'x'), bytes(index, 'y')])].slice(0, 50).map(byte => django[byte % 50]).join(''), "'"],
    'base64': index => ['client_secret: "', bytes(index, 's').toString('base64'), '"'],
    'short': index => ['auth_token = "', bytes(index, 't').toString('hex').slice(0, 20), '"'],
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const missed = Array.from({ length: 500 }, (_, index) => shape(index)).filter(([before, key, after]) =>
      /\d/.test(key) && /[a-z]/i.test(key) && redactSecrets(before + key + after).text !== before + HIDDEN + after);
    assert.ok(missed.length <= (name === 'short' ? 10 : 0), `${name}: ${missed.length} of 500, such as ${missed[0]?.[1]}`);
  }
});

test('ordinary code is returned unchanged', () => {
  const lines = ['pwd = "/content/drive/MyDrive"', 'PASSWORD = "db_password"', '{"key": "data/train/2024-01-15/part-0001.parquet"}', 'self.ssl_keyfile_password = ssl_keyfile_password',
    'connect(password=password, user=user)', 'password: str', 'password: string;', 'output_password = $pass', 'DB_PASSWORD=$db_password', 'this.password = password;', '  this.password = user.password;', 'const char* password = options.password2;', 'private_key: Ed25519PrivateKey | None', 'api_key=openai_key_2024_prod,', 'password: Optional[str] = None', 'password = form.password2.data', 'password = read_password(2)', 'if password == other2:',
    'password: ${DB_PASSWORD}', 'password = "$DB_PASSWORD"', 'password: !vault |', 'min_password: 8', '"password": "Enter your password"', 'https://user:pass@host:80/x', 'type="password"',
    'sorted(rows, key="created_at_2024")', 'token_type = "Bearer"', 'token = get_token(user1)', 'tokenizer = "bert-base-uncased-v2"', 'pad_token = "<|reserved_200|>"', 'password = getpass("Password: ")',
    'password = os.environ["DB_PASSWORD"]', 'api_key = userdata.get("OPENAI_API_KEY")', 'api_key: ${OPENAI_API_KEY}', 'api_key = "YOUR_API_KEY_123456789"',
    'secret = settings.openai_secret_value_2', 'primary_key = "customer_id_2024_v1"', `commit = "${hex}01234567"`, 'max_tokens = 4096', 'def f(password: str, key: int = 32): pass', 'if token == "end": pass',
    'url = f"postgres://{user}:{password}@{host}/db"', 'https://example.com:8080/a@b', '"password": "Password"', 'sk-learn and hf_hub_download(repo_id)'];
  for (const line of lines) assert.deepEqual(redactSecrets(line), { text: line, count: 0 }, line);
});

test('hostile text of the largest readable size is scanned quickly', () => {
  for (const unit of ['a-', '-eyJaaaaaaaaaaaa', 'sk-', 'password=', 'a://a:', 'token = "', '-----BEGIN PRIVATE KEY-----', 'A ', 'api_key: ', 'password: ', 'password="\\', 'Bearer ', 'x_password', ' ', '\n']) {
    const text = unit.repeat(Math.ceil(65_536 / unit.length)), started = performance.now();
    redactSecrets(text);
    assert.ok(performance.now() - started < 1_000, unit);
  }
});
