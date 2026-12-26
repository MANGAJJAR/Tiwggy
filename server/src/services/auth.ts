import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from '../config.ts';
import type { Db, Queryable } from '../db.ts';
import { normalizeAllergens, type Diet } from '../domain/food.ts';
import { CITIES, CITY_CENTRES, resolveCity } from '../domain/geo.ts';
import { TwiggyError } from '../errors.ts';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const newId = (prefix: string, bytes = 9) => `${prefix}_${randomBytes(bytes).toString('base64url')}`;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash!, 'hex');
  return timingSafeEqual(await scryptAsync(password, Buffer.from(salt!, 'hex'), 64), expected);
}
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

/** 16 characters without look-alikes such as 0/O and 1/I: 80 random bits, so it cannot be guessed. */
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newRecoveryCode() {
  const chars = [...randomBytes(16)].map((b) => RECOVERY_ALPHABET[b & 31]).join('');
  return chars.match(/.{4}/g)!.join('-');
}
const recoveryHash = (code: string) => sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));

export type TokenKind = 'session' | 'mcp' | 'eval';
export interface Profile {
  diet: Diet; allergens: string[]; budget: number | null; city: string; address_line: string; lat: number; lng: number;
}
/** How this request signed in. `mcp` is an outside assistant: it may order food, never manage the account. */
export interface Via { kind: TokenKind; label: string; ask_first: boolean }
export interface User { id: string; email: string | null; name: string; profile: Profile; via?: Via }
export interface ProfileInput {
  diet: Diet; allergens: string[]; budget?: number | null; city: string; address_line?: string; lat?: number; lng?: number;
}

function toProfile(input: ProfileInput): Profile {
  const city = resolveCity(input.city);
  if (!city) throw new TwiggyError('INVALID_INPUT', `Twiggy does not deliver in "${input.city.slice(0, 40)}". Cities: ${CITIES.join(', ')}.`);
  const centre = CITY_CENTRES[city]!;
  return {
    diet: input.diet,
    allergens: normalizeAllergens(input.allergens),
    budget: input.budget ?? null,
    city,
    address_line: input.address_line?.trim() || `City centre, ${city}`,
    lat: input.lat ?? centre.lat,
    lng: input.lng ?? centre.lng,
  };
}

export function authService(db: Db) {
  async function insertUser(q: Queryable, user: { email: string | null; name: string; passwordHash: string | null }, profile: Profile) {
    const id = newId('usr');
    await q.query('insert into users (id, email, name, password_hash) values ($1,$2,$3,$4)', [id, user.email, user.name, user.passwordHash]);
    await q.query(
      'insert into profiles (user_id, diet, allergens, budget, city, address_line, lat, lng) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, profile.diet, profile.allergens, profile.budget, profile.city, profile.address_line, profile.lat, profile.lng],
    );
    await q.query('insert into carts (user_id) values ($1)', [id]);
    return id;
  }

  async function issueToken(userId: string, kind: TokenKind, label = '', q: Queryable = db, askFirst = false) {
    const token = `twg_${kind}_${randomBytes(32).toString('base64url')}`;
    const ttl = kind === 'eval' ? config.evalTokenTtlMs : config.sessionTtlMs;
    const expires = new Date(Date.now() + ttl);
    const id = newId('tok');
    await q.query('insert into tokens (id, user_id, token_hash, kind, label, expires_at, ask_first) values ($1,$2,$3,$4,$5,$6,$7)',
      [id, userId, sha256(token), kind, label, expires, askFirst]);
    return { id, token, expires_at: expires.toISOString() };
  }

  return {
    issueToken,

    async signup(input: { email: string; password: string; name: string; profile: ProfileInput }) {
      const profile = toProfile(input.profile);
      const passwordHash = await hashPassword(input.password);
      return db.tx(async (q) => {
        const email = input.email.trim().toLowerCase();
        const taken = await q.query('select 1 from users where email = $1', [email]);
        if (taken.rows.length) throw new TwiggyError('CONFLICT', 'An account with this email already exists.');
        const id = await insertUser(q, { email, name: input.name.trim(), passwordHash }, profile);
        const recovery_code = newRecoveryCode();
        await q.query('update users set recovery_hash = $2 where id = $1', [id, recoveryHash(recovery_code)]);
        return { ...await issueToken(id, 'session', 'web', q), recovery_code };
      });
    },

    async login(email: string, password: string) {
      const { rows } = await db.query<{ id: string; password_hash: string | null }>(
        'select id, password_hash from users where email = $1', [email.trim().toLowerCase()]);
      const ok = await verifyPassword(password, rows[0]?.password_hash ?? DUMMY_HASH);
      if (!ok || !rows[0]?.password_hash) throw new TwiggyError('UNAUTHORIZED', 'Wrong email or password.');
      return issueToken(rows[0].id, 'session', 'web');
    },

    /** Replaces the recovery code. Asks for the password, so an unattended browser is not enough to take over the account. */
    async renewRecoveryCode(userId: string, password: string) {
      const { rows } = await db.query<{ password_hash: string | null }>('select password_hash from users where id = $1', [userId]);
      const ok = await verifyPassword(password, rows[0]?.password_hash ?? DUMMY_HASH);
      if (!ok || !rows[0]?.password_hash) throw new TwiggyError('INVALID_INPUT', 'That is not your current password.');
      const recovery_code = newRecoveryCode();
      await db.query('update users set recovery_hash = $2 where id = $1', [userId, recoveryHash(recovery_code)]);
      return { recovery_code };
    },

    /** Sets a new password with the recovery code. The code works once, and every old session and token stops working. */
    async resetPassword(input: { email: string; recovery_code: string; password: string }) {
      const passwordHash = await hashPassword(input.password); // first, so a wrong code takes as long as a right one
      const recovery_code = newRecoveryCode();
      return db.tx(async (q) => {
        // One conditional update: two requests with the same code cannot both win.
        const { rows } = await q.query<{ id: string }>(
          'update users set password_hash = $3, recovery_hash = $4 where email = $1 and recovery_hash = $2 returning id',
          [input.email.trim().toLowerCase(), recoveryHash(input.recovery_code), passwordHash, recoveryHash(recovery_code)]);
        if (!rows[0]) throw new TwiggyError('INVALID_INPUT', 'That email and recovery code do not match.');
        await q.query('delete from tokens where user_id = $1', [rows[0].id]);
        return { ...await issueToken(rows[0].id, 'session', 'web', q), recovery_code };
      });
    },

    /** Contract for the automated tests: every call creates a brand-new user with exactly this profile. */
    async evalUser(input: ProfileInput) {
      const profile = toProfile(input);
      return db.tx(async (q) => {
        const id = await insertUser(q, { email: null, name: 'Eval user', passwordHash: null }, profile);
        return issueToken(id, 'eval', 'eval', q);
      });
    },

    /** One click, no form: a fresh account per visitor, so people trying the demo never see each other's cart. */
    async demoUser() {
      const profile = toProfile({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 2000, address_line: '100 Feet Road, Indiranagar' });
      return db.tx(async (q) => issueToken(await insertUser(q, { email: null, name: 'Guest', passwordHash: null }, profile), 'session', 'demo', q));
    },

    async authenticate(token: string | undefined): Promise<User> {
      const { rows } = token
        ? await db.query(
          `select t.kind, t.label, t.ask_first, u.id, u.email, u.name, p.diet, p.allergens, p.budget, p.city, p.address_line, p.lat, p.lng
           from tokens t join users u on u.id = t.user_id join profiles p on p.user_id = u.id
           where t.token_hash = $1 and t.expires_at > now()`, [sha256(token)])
        : { rows: [] };
      if (!rows[0]) throw new TwiggyError('UNAUTHORIZED', 'Missing, unknown or expired bearer token.', { session_ended: true });
      const { id, email, name, kind, label, ask_first, ...profile } = rows[0];
      return { id, email, name, profile, via: { kind, label, ask_first } };
    },

    async byId(userId: string): Promise<User> {
      const { rows } = await db.query(
        `select u.id, u.email, u.name, p.diet, p.allergens, p.budget, p.city, p.address_line, p.lat, p.lng
         from users u join profiles p on p.user_id = u.id where u.id = $1`, [userId]);
      if (!rows[0]) throw new TwiggyError('NOT_FOUND', 'No such user.');
      const { id, email, name, ...profile } = rows[0];
      return { id, email, name, profile };
    },

    async updateProfile(userId: string, input: ProfileInput) {
      const p = toProfile(input);
      await db.query(
        'update profiles set diet=$2, allergens=$3, budget=$4, city=$5, address_line=$6, lat=$7, lng=$8 where user_id=$1',
        [userId, p.diet, p.allergens, p.budget, p.city, p.address_line, p.lat, p.lng]);
      return p;
    },

    async logout(token: string) {
      await db.query('delete from tokens where token_hash = $1', [sha256(token)]);
    },
    async listTokens(userId: string) {
      return (await db.query(
        `select id, label, ask_first, created_at, expires_at from tokens where user_id = $1 and kind = 'mcp' and expires_at > now() order by created_at desc`,
        [userId])).rows;
    },
    async revokeToken(userId: string, id: string) {
      const { rows } = await db.query('delete from tokens where id = $1 and user_id = $2 returning id', [id, userId]);
      if (!rows.length) throw new TwiggyError('NOT_FOUND', 'No such token.');
    },
  };
}
export type AuthService = ReturnType<typeof authService>;
