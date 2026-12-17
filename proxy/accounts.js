// Cue accounts: sign up and sign in with a passkey (Face ID, Touch ID or a fingerprint), no password.
// An email address is optional: it is a backup way in when every passkey is lost (a code by email, then a new passkey).
// Each person's account is its own Durable Object with SQLite storage ("user:<id>"), so accounts never share a
// database and the service grows one person at a time. Sign-in challenges wait in one more object ("challenges").
// Passkeys are checked with @simplewebauthn/server. A session is "<user id>.<secret>"; only a hash of the
// secret is stored, and signing out deletes it.
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';

const CHALLENGE_MS = 5 * 60 * 1000;
const CODE_MS = 15 * 60 * 1000, CODE_TRIES = 5, CODE_GAP_MS = 60 * 1000;
const SESSION_IDLE_MS = 365 * 24 * 60 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{16,64}$/;

export const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomId = (n = 16) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('');
}

// The name people type: one line, at most 40 letters.
export function cleanName(name) {
  const n = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim() : '';
  if (!n) throw new Error('Type your name.');
  return [...n].slice(0, 40).join('');
}

// An email address as people type it: trimmed, lower case, one @, a dot in the domain, at most 120 letters.
export function cleanEmail(email) {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (e.length > 120 || !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/.test(e)) throw new Error('Type a whole email address, like name@example.com.');
  return e;
}
const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
const cleanCode = c => String(c ?? '').replace(/\D/g, '');

// Sends one email through Resend (RESEND_API_KEY + MAIL_FROM secrets). Returns an error message, or null when sent.
export async function sendMail(env, to, subject, text) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return 'Email isn’t set up on Cue’s server yet.';
  try {
    // RESEND_URL is only for local tests, to catch the emails.
    const r = await fetch((env.RESEND_URL || 'https://api.resend.com') + '/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
    });
    return r.ok ? null : 'The email could not be sent. Try again later.';
  } catch { return 'The email could not be sent. Try again later.'; }
}
// The code email, in the app's language.
export function codeMail(code, lang, purpose) {
  if (lang === 'ru') return purpose === 'recover'
    ? { subject: `Cue: код для входа ${code}`, text: `Ваш код для входа в Cue: ${code}\n\nВведите его в приложении в течение 15 минут, затем подтвердите новый ключ входа Face ID или отпечатком.\n\nЕсли вы не просили код, просто удалите это письмо.` }
    : { subject: `Cue: код подтверждения ${code}`, text: `Ваш код подтверждения в Cue: ${code}\n\nВведите его в приложении в течение 15 минут. Тогда по этому адресу можно будет вернуть аккаунт, если вы потеряете телефон.\n\nЕсли вы не просили код, просто удалите это письмо.` };
  return purpose === 'recover'
    ? { subject: `Cue sign-in code ${code}`, text: `Your Cue sign-in code: ${code}\n\nType it in the app within 15 minutes, then confirm a new passkey with Face ID or your fingerprint.\n\nIf you didn’t ask for a code, just delete this email.` }
    : { subject: `Cue confirmation code ${code}`, text: `Your Cue confirmation code: ${code}\n\nType it in the app within 15 minutes. Then this address can get your account back if you lose your phone.\n\nIf you didn’t ask for a code, just delete this email.` };
}

// Which page is asking, and the passkey "site" (rpID) it belongs to. Only Cue's own pages may use accounts.
export function relyingParty(request, env) {
  const origin = request.headers.get('origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || 'https://elenabli.github.io').split(',').map(s => s.trim());
  if (!allowed.includes(origin)) throw new Error('Accounts work only from the Cue app.');
  return { origin, rpID: new URL(origin).hostname };
}

// The challenge the browser signed, read from its clientDataJSON.
export function signedChallenge(response) {
  try {
    const b64 = response.response.clientDataJSON.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64)).challenge || '';
  } catch { return ''; }
}

// Called through fetch with {method, args}, so it needs nothing beyond the free plan's SQLite Durable Objects.
export class Account {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS profile (id TEXT PRIMARY KEY, name TEXT NOT NULL, joined INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT, created INTEGER NOT NULL, last_used INTEGER);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, created INTEGER NOT NULL, last_used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS challenges (challenge TEXT PRIMARY KEY, name TEXT, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS email (id INTEGER PRIMARY KEY CHECK (id = 1), address TEXT, pending TEXT, code TEXT, expires INTEGER, tries INTEGER, sent INTEGER);
      CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), user TEXT NOT NULL, code TEXT, expires INTEGER, tries INTEGER, sent INTEGER);`);
  }
  async fetch(request) {
    const { method, args } = await request.json();
    if (!Account.METHODS.includes(method)) return Response.json({ error: 'Unknown method.' }, { status: 400 });
    try { return Response.json({ value: (await this[method](...args)) ?? null }); }
    catch (e) { return Response.json({ error: e.message }, { status: 409 }); }
  }
  // Challenges: each is used once and only within five minutes.
  keepChallenge(challenge, name = null) {
    const now = Date.now();
    this.sql.exec('DELETE FROM challenges WHERE expires < ?', now);
    this.sql.exec('INSERT OR REPLACE INTO challenges VALUES (?, ?, ?)', challenge, name, now + CHALLENGE_MS);
  }
  useChallenge(challenge) {
    const row = this.sql.exec('SELECT name, expires FROM challenges WHERE challenge = ?', challenge).toArray()[0];
    if (!row) return null;
    this.sql.exec('DELETE FROM challenges WHERE challenge = ?', challenge);
    return row.expires >= Date.now() ? { name: row.name } : null;
  }
  profile() {
    const p = this.sql.exec('SELECT id, name, joined FROM profile').toArray()[0];
    if (!p) return null;
    const e = this.sql.exec('SELECT address, pending FROM email').toArray()[0];
    return { id: p.id, name: p.name, joined: p.joined, email: e?.address || null, pendingEmail: e?.pending || null };
  }

  // A code waits in a row: its hash, when it ends, wrong tries left, when it was sent (one email a minute).
  async startCode(table, setCols, setVals) {
    const row = this.sql.exec(`SELECT sent FROM ${table}`).toArray()[0];
    if (row?.sent && row.sent > Date.now() - CODE_GAP_MS) throw new Error('A code was sent a moment ago. Wait a minute before asking for another.');
    const code = newCode(), now = Date.now();
    const sets = [...setCols, 'code', 'expires', 'tries', 'sent'].map(c => c + ' = ?').join(', ');
    this.sql.exec(`UPDATE ${table} SET ${sets}`, ...setVals, await sha256(code), now + CODE_MS, CODE_TRIES, now);
    return code;
  }
  async checkCode(table, code) {
    const row = this.sql.exec(`SELECT code, expires, tries FROM ${table}`).toArray()[0];
    if (!row?.code || row.expires < Date.now() || row.tries <= 0) throw new Error('This code has ended. Ask for a new one.');
    if (await sha256(cleanCode(code)) !== row.code) {
      this.sql.exec(`UPDATE ${table} SET tries = tries - 1`);
      throw new Error(row.tries > 1 ? 'This code is wrong. Check the email and try again.' : 'This code has ended. Ask for a new one.');
    }
    this.sql.exec(`UPDATE ${table} SET code = NULL, expires = NULL, tries = NULL`);
  }

  // The account's email: a code goes to the new address; the address counts only once the code comes back.
  async askEmail(address) {
    if (!this.profile()) throw new Error('Signed out.');
    this.sql.exec('INSERT OR IGNORE INTO email (id) VALUES (1)');
    return this.startCode('email', ['pending'], [address]);
  }
  async confirmEmail(code) {
    const e = this.sql.exec('SELECT pending, address FROM email').toArray()[0];
    if (!e?.pending) throw new Error('This code has ended. Ask for a new one.');
    await this.checkCode('email', code);
    return { address: e.pending, old: e.address };
  }
  setEmail(address) {
    this.sql.exec('INSERT OR IGNORE INTO email (id) VALUES (1)');
    this.sql.exec('UPDATE email SET address = ?, pending = NULL, code = NULL, sent = NULL', address);
  }
  dropPending() { this.sql.exec('UPDATE email SET pending = NULL, code = NULL, sent = NULL'); }

  // In an "email:<hash>" object: which account this address belongs to, and its sign-in code.
  owner() { return this.sql.exec('SELECT user FROM owner').toArray()[0]?.user || null; }
  claim(user) {
    const now = this.owner();
    if (now && now !== user) throw new Error('This email belongs to another Cue account.');
    this.sql.exec('INSERT OR REPLACE INTO owner (id, user) VALUES (1, ?)', user);
  }
  release(user) { if (this.owner() === user) this.sql.exec('DELETE FROM owner'); }
  async askSignIn() { return this.owner() ? this.startCode('owner', [], []) : null; }
  async useSignIn(code) { await this.checkCode('owner', code); return this.owner(); }

  // A new passkey for an existing account (after an email code). Returns a new session.
  addPasskey(credential) {
    if (!this.profile()) throw new Error('No Cue account uses this email anymore.');
    const now = Date.now();
    this.sql.exec('INSERT OR REPLACE INTO passkeys VALUES (?, ?, ?, ?, ?, ?)', credential.id, credential.publicKey, credential.counter,
      JSON.stringify(credential.transports || []), now, now);
    return this.newSession();
  }
  create(id, name, credential) {
    if (this.profile()) throw new Error('This account already exists.');
    const now = Date.now();
    this.sql.exec('INSERT INTO profile VALUES (?, ?, ?)', id, name, now);
    this.sql.exec('INSERT INTO passkeys VALUES (?, ?, ?, ?, ?, ?)', credential.id, credential.publicKey, credential.counter,
      JSON.stringify(credential.transports || []), now, now);
    return this.newSession();
  }
  passkey(id) {
    const k = this.sql.exec('SELECT id, public_key, counter, transports FROM passkeys WHERE id = ?', id).toArray()[0];
    return k ? { id: k.id, publicKey: k.public_key, counter: k.counter, transports: JSON.parse(k.transports || '[]') } : null;
  }
  signedIn(id, counter) {
    this.sql.exec('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?', counter, Date.now(), id);
    return this.newSession();
  }
  async newSession() {
    const secret = randomId(32), now = Date.now();
    this.sql.exec('INSERT INTO sessions VALUES (?, ?, ?)', await sha256(secret), now, now);
    return secret;
  }
  async checkSession(secret) {
    const hash = await sha256(secret), now = Date.now();
    const s = this.sql.exec('SELECT last_used FROM sessions WHERE hash = ?', hash).toArray()[0];
    if (!s || s.last_used < now - SESSION_IDLE_MS) return null;
    // Note use at most once an hour, so reading the profile stays cheap.
    if (s.last_used < now - 3600000) this.sql.exec('UPDATE sessions SET last_used = ? WHERE hash = ?', now, hash);
    return this.profile();
  }
  // Delete the account: everything this object stores (name, email, passkeys, sessions). The passkey stays on the
  // phone but no longer signs in. Returns the email address, so its "email:" object can forget the account too.
  deleteAccount() {
    const email = this.profile()?.email || null;
    this.sql.exec('DELETE FROM sessions; DELETE FROM passkeys; DELETE FROM profile; DELETE FROM challenges; DELETE FROM email;');
    return email;
  }
  async endSession(secret) {
    this.sql.exec('DELETE FROM sessions WHERE hash = ?', await sha256(secret));
  }
}
Account.METHODS = ['keepChallenge', 'useChallenge', 'profile', 'create', 'passkey', 'signedIn', 'checkSession', 'endSession', 'deleteAccount',
  'askEmail', 'confirmEmail', 'setEmail', 'dropPending', 'owner', 'claim', 'release', 'askSignIn', 'useSignIn', 'addPasskey'];

// A small client for one Account object: account(env, id).profile() and so on.
function stubFor(env, name) {
  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(name));
  // No "then", so an async function can return a client without it being taken for a promise.
  return new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async (...args) => {
    const r = await (await stub.fetch('https://account/', { method: 'POST', body: JSON.stringify({ method, args }) })).json();
    if (r.error) throw new Error(r.error);
    return r.value;
  } });
}
const account = (env, id) => stubFor(env, 'user:' + id);
const challenges = env => stubFor(env, 'challenges');
const mailbox = async (env, address) => stubFor(env, 'email:' + await sha256(address));
const lang = body => body.lang === 'ru' ? 'ru' : 'en';
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

// The signed-in person for a request ("Authorization: Bearer <user id>.<secret>"), or null.
export async function whoIs(request, env) {
  const m = /^Bearer ([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('authorization') || '');
  if (!m || !env.ACCOUNTS) return null;
  const profile = await account(env, m[1]).checkSession(m[2]);
  return profile ? { ...profile, token: m[1] + '.' + m[2] } : null;
}

// Handles /account/...; returns a Response body and status, or null when the path isn't an account path.
// `limit(kind)` counts sign-ups ('signup') and emails ('mail') per address (see takeQuota in worker.js) and returns a message when used up.
export async function accountRoute(request, env, path, limit) {
  if (!env.ACCOUNTS) return { status: 503, body: { error: 'Accounts are not set up yet.' } };
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  let rp;
  try { rp = relyingParty(request, env); } catch (e) { return { status: 403, body: { error: e.message } }; }

  if (path === '/account/register/options' && request.method === 'POST') {
    let name;
    try { name = cleanName(body.name); } catch (e) { return { status: 400, body: { error: e.message } }; }
    const limited = await limit('signup');
    if (limited) return { status: 429, body: { error: limited } };
    const idBytes = crypto.getRandomValues(new Uint8Array(16)), id = b64url(idBytes);
    const options = await generateRegistrationOptions({
      rpName: 'Cue', rpID: rp.rpID, userName: name, userDisplayName: name,
      userID: idBytes,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
    await account(env, id).keepChallenge(options.challenge, name);
    return { status: 200, body: { user: id, options } };
  }

  if (path === '/account/register/verify' && request.method === 'POST') {
    if (typeof body.user !== 'string' || !ID.test(body.user) || !body.response) return { status: 400, body: { error: 'Bad request.' } };
    const stub = account(env, body.user);
    const challenge = signedChallenge(body.response);
    const pending = challenge && await stub.useChallenge(challenge);
    if (!pending) return { status: 400, body: { error: 'This took too long. Try again.' } };
    let result;
    try {
      result = await verifyRegistrationResponse({ response: body.response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: false });
    } catch { result = null; }
    if (!result || !result.verified) return { status: 400, body: { error: 'The passkey could not be checked. Try again.' } };
    const { credential } = result.registrationInfo;
    const saved = { id: credential.id, publicKey: b64url(credential.publicKey), counter: credential.counter, transports: credential.transports };
    // A challenge for an account that already exists was made after an email code: add this passkey to it.
    const existing = await stub.profile();
    if (existing) {
      try {
        const secret = await stub.addPasskey(saved);
        return { status: 200, body: { token: body.user + '.' + secret, name: existing.name } };
      } catch (e) { return { status: 409, body: { error: e.message } }; }
    }
    try {
      const secret = await stub.create(body.user, pending.name, { id: credential.id, publicKey: b64url(credential.publicKey), counter: credential.counter, transports: credential.transports });
      return { status: 200, body: { token: body.user + '.' + secret, name: pending.name } };
    } catch (e) { return { status: 409, body: { error: e.message } }; }
  }

  if (path === '/account/login/options' && request.method === 'POST') {
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'preferred', allowCredentials: [] });
    await challenges(env).keepChallenge(options.challenge);
    return { status: 200, body: { options } };
  }

  if (path === '/account/login/verify' && request.method === 'POST') {
    const response = body.response;
    const user = response && response.response && response.response.userHandle;
    if (typeof user !== 'string' || !ID.test(user) || typeof response.id !== 'string') return { status: 400, body: { error: 'This passkey is not for Cue.' } };
    const challenge = signedChallenge(response);
    if (!challenge || !await challenges(env).useChallenge(challenge)) return { status: 400, body: { error: 'This took too long. Try again.' } };
    const stub = account(env, user);
    const stored = await stub.passkey(response.id);
    if (!stored) return { status: 404, body: { error: 'No Cue account uses this passkey. It may have been deleted.' } };
    const credential = { ...stored, publicKey: fromB64url(stored.publicKey) };
    let result;
    try {
      result = await verifyAuthenticationResponse({ response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID, credential, requireUserVerification: false });
    } catch { result = null; }
    if (!result || !result.verified) return { status: 400, body: { error: 'The passkey could not be checked. Try again.' } };
    const secret = await stub.signedIn(credential.id, result.authenticationInfo.newCounter);
    const profile = await stub.profile();
    return { status: 200, body: { token: user + '.' + secret, name: profile.name } };
  }

  if (path === '/account' && request.method === 'GET') {
    const me = await whoIs(request, env);
    if (!me) return { status: 401, body: { error: 'Signed out.' } };
    return { status: 200, body: { name: me.name, joined: me.joined, email: me.email, pendingEmail: me.pendingEmail } };
  }

  // Add or change the backup email: send a code to it (signed in).
  if (path === '/account/email' && request.method === 'POST') {
    const me = await whoIs(request, env);
    if (!me) return { status: 401, body: { error: 'Signed out.' } };
    let address;
    try { address = cleanEmail(body.email); } catch (e) { return { status: 400, body: { error: e.message } }; }
    if (address === me.email) return { status: 400, body: { error: 'This is already your email.' } };
    const other = await (await mailbox(env, address)).owner();
    if (other && other !== me.id) return { status: 409, body: { error: 'This email belongs to another Cue account.' } };
    const limited = await limit('mail');
    if (limited) return { status: 429, body: { error: limited } };
    let code;
    try { code = await account(env, me.id).askEmail(address); } catch (e) { return { status: 429, body: { error: e.message } }; }
    const mail = codeMail(code, lang(body), 'confirm');
    const failed = await sendMail(env, address, mail.subject, mail.text);
    if (failed) { await account(env, me.id).dropPending(); return { status: 503, body: { error: failed } }; }
    return { status: 200, body: { ok: true, pendingEmail: address } };
  }

  // The code from that email: the address becomes the account's backup way in.
  if (path === '/account/email/confirm' && request.method === 'POST') {
    const me = await whoIs(request, env);
    if (!me) return { status: 401, body: { error: 'Signed out.' } };
    const stub = account(env, me.id);
    let got;
    try { got = await stub.confirmEmail(body.code); } catch (e) { return { status: 400, body: { error: e.message } }; }
    try { await (await mailbox(env, got.address)).claim(me.id); } catch (e) { return { status: 409, body: { error: e.message } }; }
    if (got.old) await (await mailbox(env, got.old)).release(me.id);
    await stub.setEmail(got.address);
    return { status: 200, body: { email: got.address } };
  }

  // Remove the backup email.
  if (path === '/account/email/remove' && request.method === 'POST') {
    const me = await whoIs(request, env);
    if (!me) return { status: 401, body: { error: 'Signed out.' } };
    if (me.email) await (await mailbox(env, me.email)).release(me.id);
    await account(env, me.id).setEmail(null);
    return { status: 200, body: { email: null } };
  }

  // Lost passkey: a sign-in code to the account's email. The answer is the same whether or not the address has an
  // account, so nobody can use this to find out who uses Cue.
  if (path === '/account/recover' && request.method === 'POST') {
    let address;
    try { address = cleanEmail(body.email); } catch (e) { return { status: 400, body: { error: e.message } }; }
    const limited = await limit('mail');
    if (limited) return { status: 429, body: { error: limited } };
    let code;
    try { code = await (await mailbox(env, address)).askSignIn(); } catch (e) { return { status: 429, body: { error: e.message } }; }
    if (code) {
      const mail = codeMail(code, lang(body), 'recover');
      const failed = await sendMail(env, address, mail.subject, mail.text);
      if (failed) return { status: 503, body: { error: failed } };
    }
    return { status: 200, body: { ok: true } };
  }

  // The sign-in code: passkey options for the account it belongs to. The new passkey then goes to
  // /account/register/verify, which adds it to that account and signs in.
  if (path === '/account/recover/options' && request.method === 'POST') {
    let address;
    try { address = cleanEmail(body.email); } catch (e) { return { status: 400, body: { error: e.message } }; }
    let user;
    try { user = await (await mailbox(env, address)).useSignIn(body.code); } catch (e) { return { status: 400, body: { error: e.message } }; }
    const stub = account(env, user);
    const profile = user && await stub.profile();
    if (!profile) return { status: 404, body: { error: 'No Cue account uses this email anymore.' } };
    const options = await generateRegistrationOptions({
      rpName: 'Cue', rpID: rp.rpID, userName: profile.name, userDisplayName: profile.name,
      userID: fromB64url(user),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
    await stub.keepChallenge(options.challenge, profile.name);
    return { status: 200, body: { user, options } };
  }

  if (path === '/account/logout' && request.method === 'POST') {
    const me = await whoIs(request, env);
    if (me) await account(env, me.id).endSession(me.token.split('.')[1]);
    return { status: 200, body: { ok: true } };
  }

  if (path === '/account/delete' && request.method === 'POST') {
    const me = await whoIs(request, env);
    if (!me) return { status: 401, body: { error: 'Signed out.' } };
    const email = await account(env, me.id).deleteAccount();
    if (email) await (await mailbox(env, email)).release(me.id);
    return { status: 200, body: { ok: true } };
  }

  return null;
}
