// Backup email and account deletion, run through the proxy's routes with real SQLite accounts (node:sqlite).
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

(async () => {
  const acc = await import(pathToFileURL(path.join(__dirname, '../proxy/accounts.js')).href);
  const worker = await import(pathToFileURL(path.join(__dirname, '../proxy/worker.js')).href);

  // One SQLite database per account object, like a Durable Object's storage.sql.
  const sqlFor = () => {
    const db = new DatabaseSync(':memory:');
    return { exec(q, ...binds) {
      if (!binds.length && q.split(';').filter(x => x.trim()).length > 1) { db.exec(q); return { toArray: () => [] }; }
      const rows = db.prepare(q).all(...binds.map(b => b === undefined ? null : b));
      return { toArray: () => rows.map(r => ({ ...r })) };
    } };
  };
  const objects = new Map();
  const ACCOUNTS = { idFromName: n => n, get: n => {
    if (!objects.has(n)) objects.set(n, new acc.Account({ storage: { sql: sqlFor() } }));
    const o = objects.get(n);
    return { fetch: (u, init) => o.fetch(new Request(u, init)) };
  } };
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    if (String(u) === 'https://api.resend.com/emails') { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    return realFetch(u, init);
  };
  const env = { ALLOWED_ORIGINS: 'https://elenabli.github.io', ACCOUNTS, RESEND_API_KEY: 'k', MAIL_FROM: 'Cue <cue@example.com>' };
  const call = async (p, body, token, e = env) => {
    const r = await worker.default.fetch(new Request('https://p.dev' + p, { method: body ? 'POST' : 'GET',
      headers: { origin: 'https://elenabli.github.io', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }), e);
    return { status: r.status, body: await r.json() };
  };
  const codeIn = mail => /(\d{6})/.exec(mail.subject)[1];
  const newAccount = async (id, name) => {
    const secret = await ACCOUNTS.get('user:' + id).fetch('https://a/', { method: 'POST', body: JSON.stringify({ method: 'create', args: [id, name, { id: 'pk-' + id, publicKey: 'x', counter: 0 }] }) }).then(r => r.json());
    return id + '.' + secret.value;
  };

  assert.equal(acc.cleanEmail('  Lena@Example.COM '), 'lena@example.com');
  for (const bad of ['', 'lena', 'lena@', 'a b@c.de', 'x@y', 5]) assert.throws(() => acc.cleanEmail(bad), /whole email/);
  assert.match(acc.codeMail('123456', 'ru', 'recover').subject, /код для входа 123456/);
  assert.match(acc.codeMail('123456', 'en', 'confirm').text, /confirmation code: 123456/);
  assert.match(await acc.sendMail({}, 'a@b.cd', 's', 't'), /isn’t set up/);

  const lena = await newAccount('AAAAAAAAAAAAAAAAAAAAAA', 'Lena');
  const ann = await newAccount('BBBBBBBBBBBBBBBBBBBBBB', 'Ann');
  assert.deepEqual((await call('/account', null, lena)).body, { name: 'Lena', joined: (await call('/account', null, lena)).body.joined, email: null, pendingEmail: null });

  // Adding an email: a code goes there; a wrong code is refused; the right one sets it.
  assert.equal((await call('/account/email', { email: 'lena@example.com' })).status, 401, 'signed out');
  assert.equal((await call('/account/email', { email: 'nope' }, lena)).status, 400);
  assert.equal((await call('/account/email', { email: 'Lena@Example.com', lang: 'ru' }, lena)).status, 200);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ['lena@example.com']);
  assert.match(sent[0].subject, /код подтверждения/);
  assert.equal((await call('/account', null, lena)).body.pendingEmail, 'lena@example.com');
  assert.equal((await call('/account/email', { email: 'lena@example.com' }, lena)).status, 429, 'one email a minute');
  const code = codeIn(sent[0]);
  const wrong = code === '000000' ? '111111' : '000000';
  const r1 = await call('/account/email/confirm', { code: wrong }, lena);
  assert.equal(r1.status, 400); assert.match(r1.body.error, /wrong/);
  assert.deepEqual((await call('/account/email/confirm', { code: code.slice(0, 3) + ' ' + code.slice(3) }, lena)).body, { email: 'lena@example.com' });
  assert.equal((await call('/account', null, lena)).body.email, 'lena@example.com');
  assert.equal((await call('/account/email/confirm', { code }, lena)).status, 400, 'a code works once');

  // Another account can't take the same email.
  const taken = await call('/account/email', { email: 'lena@example.com' }, ann);
  assert.equal(taken.status, 409); assert.match(taken.body.error, /another Cue account/);

  // Lost passkey: a code to the email gives passkey options for Lena's account. Unknown emails get the same answer and no email.
  const before = sent.length;
  assert.deepEqual((await call('/account/recover', { email: 'nobody@example.com' })).body, { ok: true });
  assert.equal(sent.length, before, 'no email for an address without an account');
  assert.deepEqual((await call('/account/recover', { email: 'LENA@example.com' })).body, { ok: true });
  assert.equal(sent.length, before + 1);
  assert.match(sent.at(-1).subject, /sign-in code/);
  const signIn = codeIn(sent.at(-1));
  assert.equal((await call('/account/recover/options', { email: 'nobody@example.com', code: signIn })).status, 400);
  const opts = await call('/account/recover/options', { email: 'lena@example.com', code: signIn });
  assert.equal(opts.status, 200);
  assert.equal(opts.body.user, 'AAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(opts.body.options.user.id, 'AAAAAAAAAAAAAAAAAAAAAA', 'the new passkey belongs to the same account');
  assert.equal(opts.body.options.user.name, 'Lena');
  assert.equal((await call('/account/recover/options', { email: 'lena@example.com', code: signIn })).status, 400, 'used once');

  // Five wrong tries end a code.
  objects.get('email:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('lena@example.com')))].map(b => b.toString(16).padStart(2, '0')).join('')).sql.exec('UPDATE owner SET sent = 0');
  await call('/account/recover', { email: 'lena@example.com' });
  const fresh = codeIn(sent.at(-1)), bad = fresh === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await call('/account/recover/options', { email: 'lena@example.com', code: bad })).status, 400);
  const ended = await call('/account/recover/options', { email: 'lena@example.com', code: fresh });
  assert.match(ended.body.error, /ended/);

  // Without email set up on the server, the app gets a clear message.
  const noMail = await call('/account/email', { email: 'ann@example.com' }, ann, { ...env, RESEND_API_KEY: '' });
  assert.equal(noMail.status, 503); assert.match(noMail.body.error, /isn’t set up/);
  assert.equal((await call('/account', null, ann)).body.pendingEmail, null, 'a failed send leaves nothing waiting');

  // Deleting Lena's account signs her out and frees the email for someone else.
  assert.equal((await call('/account/delete', {}, lena)).status, 200);
  assert.equal((await call('/account', null, lena)).status, 401);
  const n = sent.length;
  await call('/account/recover', { email: 'lena@example.com' });
  assert.equal(sent.length, n, 'a deleted account gets no sign-in codes');
  assert.equal((await call('/account/email', { email: 'lena@example.com' }, ann)).status, 200);

  // Removing an email.
  await call('/account/email/confirm', { code: codeIn(sent.at(-1)) }, ann);
  assert.equal((await call('/account', null, ann)).body.email, 'lena@example.com');
  assert.deepEqual((await call('/account/email/remove', {}, ann)).body, { email: null });
  assert.equal((await call('/account', null, ann)).body.email, null);

  globalThis.fetch = realFetch;
  console.log('Account email passed: add, confirm, one owner per email, sign-in codes, tries, delete, remove.');
})().catch(e => { console.error(e); process.exit(1); });
