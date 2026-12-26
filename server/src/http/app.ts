import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { ChatBusyError, KeyProblemError, ModelsExhaustedError, type Genie } from '../agent/genie.ts';
import { checkModels, modelsFor, NoModelError, PROVIDERS, type ProviderName } from '../agent/model.ts';
import { config } from '../config.ts';
import { ALLERGENS, DIETS } from '../domain/food.ts';
import { CITIES } from '../domain/geo.ts';
import { TwiggyError } from '../errors.ts';
import { subscribe } from '../events.ts';
import { mcpHandler } from '../mcp/server.ts';
import { TOOLS } from '../mcp/tools.ts';
import { runAttacks } from '../rogue/attacks.ts';
import type { User } from '../services/auth.ts';
import type { Services } from '../services/index.ts';
import { rateLimit } from './rateLimit.ts';

const COOKIE = 'twiggy_session';

const profileSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  city: z.string().min(1).max(40),
  budget: z.number().int().positive().max(100_000).nullish(),
  address_line: z.string().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
const OWN_KEY_PROVIDERS = (Object.keys(PROVIDERS) as ProviderName[]).filter((p) => p !== 'custom'); // no free choice of host
const ownKeySchema = z.object({
  provider: z.enum(OWN_KEY_PROVIDERS as [ProviderName, ...ProviderName[]], 'Choose an AI provider from the list.'),
  key: z.string().trim().regex(/^[\x21-\x7e]{8,400}$/, 'That does not look like an AI key.'),
  model: z.string().trim().regex(/^[\w.:/@-]{1,100}$/, 'That does not look like a model name.').optional(),
});
function ownModels(req: Request) {
  if (!req.get('x-ai-key')) return undefined;
  const parsed = ownKeySchema.safeParse({ provider: req.get('x-ai-provider'), key: req.get('x-ai-key'), model: req.get('x-ai-model') || undefined });
  if (!parsed.success) throw new TwiggyError('INVALID_INPUT', parsed.error.issues[0]!.message);
  const { provider, key, model } = parsed.data;
  const models = modelsFor(provider, key, model ? [model] : []);
  if (!models.length) throw new TwiggyError('INVALID_INPUT', `Enter the name of the ${PROVIDERS[provider].label} model to use.`);
  return models;
}

const resetSchema = z.object({ email: z.string().max(200), recovery_code: z.string().max(60), password: z.string().min(8).max(200) });

/** What the user reads when a chat turn fails: what happened, and what still works. */
function chatProblem(err: unknown, ownKey: boolean): string {
  if (err instanceof ChatBusyError) return err.message;
  if (err instanceof NoModelError) return 'Without an AI key I only understand plain orders, such as "2 masala dosa" or "show me biryani options". Add your own key under AI key for a real conversation.';
  if (err instanceof KeyProblemError) return `${err.message} Your cart is safe.`;
  if (err instanceof ModelsExhaustedError) {
    const seconds = Math.ceil((err.until.getTime() - Date.now()) / 1000);
    if (seconds < 120) return `Genie is busy right now. Try again in about ${Math.max(seconds, 5)} seconds, or type just a dish name, such as "masala dosa", which works without AI. Your cart is safe.`;
    const at = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(err.until);
    return `${ownKey ? 'Your AI key has used up its limit' : 'Genie has used up its free AI limit'} and can chat again at about ${at}. Until then, type just a dish name, such as "masala dosa", which works without AI. Your cart is safe.${ownKey ? '' : ' You can also add your own AI key.'}`;
  }
  return 'Genie could not reach its AI model. Nothing was ordered. Try again, or type just a dish name, such as "masala dosa", which works without AI.';
}

const signupSchema = z.object({
  email: z.email().max(200), password: z.string().min(8).max(200), name: z.string().trim().min(1).max(80), profile: profileSchema,
});

export function createApp(services: Services, genie: Genie, self: () => string) {
  const { auth, carts, catalog, orders } = services;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // one hosting proxy in front, so rate limits see the real client IP

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    });
    next();
  });
  app.use(express.json({ limit: '200kb' }));

  const tokenOf = (req: Request) => {
    const header = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (header) return header;
    const cookie = req.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    return cookie?.slice(COOKIE.length + 1);
  };
  const bearer = (req: Request) => auth.authenticate(/^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1]);
  /** Wraps a handler that needs a signed-in user. */
  const as = (fn: (user: User, req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    const out = await fn(await auth.authenticate(tokenOf(req)), req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  };
  /** For the account itself: profile, tokens, approvals. An assistant's token is for ordering, so it stops here. */
  const asOwner = (fn: Parameters<typeof as>[0]) => as(async (user, req, res) => {
    if (user.via?.kind === 'mcp') throw new TwiggyError('FORBIDDEN', 'An assistant\'s token cannot do this. Only the user can, signed in to Twiggy.');
    return fn(user, req, res);
  });
  const setSession = (res: Response, session: { token: string }) => {
    res.cookie(COOKIE, session.token, { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: config.sessionTtlMs, path: '/' });
    return { ok: true };
  };
  const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, profile: u.profile });
  /** Runs an MCP tool definition from REST, so both doors share validation and behaviour. */
  const tool = (name: string, user: User, input: unknown) => TOOLS[name]!.run(services, user, TOOLS[name]!.input.parse(input ?? {}));

  app.get('/healthz', async (_req, res) => {
    await services.db.query('select 1');
    res.json({ ok: true, genie: genie.ready });
  });

  // MCP
  app.all('/mcp', rateLimit(600), mcpHandler(services, bearer));

  // Contract for the automated tests
  app.post('/api/eval/token', rateLimit(300), async (req, res) => {
    const { token } = await auth.evalUser(profileSchema.parse(req.body));
    res.json({ token });
  });

  // Accounts
  const authLimit = rateLimit(20);
  app.get('/api/meta', (_req, res) => void res.json({ cities: CITIES, diets: DIETS, genie: genie.ready, live: !process.env.VERCEL, temporary: Boolean(process.env.VERCEL) && !config.databaseUrl }));
  app.get('/api/fit', rateLimit(240), async (req, res) => {
    const q = z.object({ city: z.enum(CITIES as unknown as [string, ...string[]]), diet: z.enum(DIETS), allergens: z.string().max(200).default('') }).parse(req.query);
    const allergens = q.allergens.split(',').filter(Boolean).map((a) => z.enum(ALLERGENS).parse(a));
    res.json(await services.catalog.fit(q.city, { diet: q.diet, allergens }));
  });
  app.post('/api/auth/signup', authLimit, async (req, res) => {
    const session = await auth.signup(signupSchema.parse(req.body));
    res.status(201).json({ ...setSession(res, session), recovery_code: session.recovery_code });
  });
  app.post('/api/auth/reset', authLimit, async (req, res) => {
    const session = await auth.resetPassword(resetSchema.parse(req.body));
    res.json({ ...setSession(res, session), recovery_code: session.recovery_code });
  });
  app.post('/api/auth/demo', rateLimit(20), async (_req, res) => { res.status(201).json(setSession(res, await auth.demoUser())); });
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const { email, password } = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(req.body);
    res.json(setSession(res, await auth.login(email, password)));
  });
  app.post('/api/auth/logout', async (req, res) => {
    const token = tokenOf(req);
    if (token) await auth.logout(token);
    res.clearCookie(COOKIE, { path: '/' }).json({ ok: true });
  });
  app.get('/api/me', as(async (user) => publicUser(user)));
  app.put('/api/me/profile', asOwner(async (user, req) => {
    const profile = await auth.updateProfile(user.id, profileSchema.parse(req.body));
    return { ...publicUser(user), profile };
  }));
  app.post('/api/me/recovery-code', authLimit, asOwner(async (user, req) => {
    const { password } = z.object({ password: z.string().max(200) }).parse(req.body);
    return auth.renewRecoveryCode(user.id, password);
  }));
  app.get('/api/tokens', asOwner(async (user) => auth.listTokens(user.id)));
  app.post('/api/tokens', authLimit, asOwner(async (user, req) => {
    const { label, ask_first } = z.object({ label: z.string().trim().min(1).max(60), ask_first: z.boolean().default(false) }).parse(req.body);
    return auth.issueToken(user.id, 'mcp', label, undefined, ask_first);
  }));
  app.delete('/api/tokens/:id', asOwner(async (user, req) => auth.revokeToken(user.id, String(req.params.id))));

  // Commerce
  const num = z.coerce.number().optional();
  app.get('/api/restaurants', as(async (user, req) => {
    const q = z.object({
      query: z.string().optional(), cuisine: z.string().optional(), restaurant_name: z.string().optional(),
      veg_only: z.stringbool().optional(), min_price: num, max_price: num, min_rating: num, max_eta_minutes: num,
      min_spice: num, max_spice: num, sort_by: z.string().optional(), limit: num,
    }).parse(req.query);
    return tool('search_restaurants', user, q);
  }));
  app.get('/api/restaurants/:id/menu', as(async (user, req) => tool('get_menu', user, { restaurant_id: req.params.id })));
  app.get('/api/cart', as(async (user) => carts.get(user)));
  app.post('/api/cart/items', as(async (user, req) => tool('add_to_cart', user, req.body)));
  app.patch('/api/cart/items/:dishId', as(async (user, req) => tool('update_cart_item', user, { ...req.body, dish_id: req.params.dishId })));
  app.put('/api/cart/limits', as(async (user, req) => tool('set_order_limits', user, req.body)));
  app.delete('/api/cart', as(async (user) => carts.clear(user)));
  app.post('/api/orders/preview', as(async (user) => orders.preview(user)));
  app.post('/api/orders', as(async (user, req) => tool('place_order', user, req.body)));
  app.get('/api/orders', as(async (user) => orders.list(user)));
  app.get('/api/orders/:id', as(async (user, req) => orders.track(user, String(req.params.id))));
  app.get('/api/approvals', asOwner(async (user) => orders.approvals(user)));
  app.post('/api/approvals/:id', asOwner(async (user, req) => orders.answerApproval(user, String(req.params.id), z.object({ approve: z.boolean() }).parse(req.body).approve)));
  app.post('/api/orders/:id/reorder', as(async (user, req) => orders.reorder(user, String(req.params.id))));
  app.post('/api/orders/:id/cancel', as(async (user, req) => orders.cancel(user, String(req.params.id))));

  // Group orders: anyone with the link can add to the owner's cart, under the owner's rules. Only the owner can order.
  app.post('/api/cart/share', as(async (user) => ({ code: await carts.share(user) })));
  const groupLimit = rateLimit(60);
  const groupView = async (code: string) => {
    const owner = await auth.byId(await carts.ownerOfShare(code));
    const cart = await carts.get(owner);
    const { restaurant, items, total, item_count, eta_minutes, limits } = cart;
    const menu = restaurant ? (await catalog.menu(owner, restaurant.restaurant_id, await carts.rules(owner))).dishes.filter((d) => d.allowed) : [];
    return { host: owner.name.split(' ')[0], restaurant, items, total, item_count, eta_minutes, limits: { diet: limits.diet, avoid_allergens: limits.avoid_allergens }, menu };
  };
  app.get('/api/group/:code', groupLimit, async (req, res) => { res.json(await groupView(String(req.params.code))); });
  app.post('/api/group/:code/items', groupLimit, async (req, res) => {
    const code = String(req.params.code);
    const body = z.object({
      dish_id: z.string().max(40), quantity: z.number().int().min(1).max(5).default(1),
      name: z.string().trim().regex(/^[\p{L}\p{M}\p{N} .'-]{1,30}$/u, 'Use letters and numbers only'),
      allergens: z.array(z.string().max(40)).max(10).default([]),
    }).parse(req.body);
    const owner = await auth.byId(await carts.ownerOfShare(code));
    const { restaurant } = await carts.get(owner);
    const { dish } = await catalog.dishWithRestaurant(body.dish_id);
    if (!restaurant || dish.restaurant_id !== restaurant.restaurant_id) throw new TwiggyError('DIFFERENT_RESTAURANT', 'Pick a dish from this restaurant.');
    await carts.add(owner, { dish_id: body.dish_id, quantity: body.quantity, added_by: body.name, extra_allergens: body.allergens });
    res.json(await groupView(code));
  });

  app.get('/api/suggestions', as(async (user) => services.suggest(user)));

  // The Rogue AI test. Public, so anyone can check the claim; it only ever touches two accounts it makes and deletes.
  let attacking = 0;
  app.post('/api/rogue', rateLimit(6), async (_req, res) => {
    if (attacking >= 3) throw new TwiggyError('RATE_LIMITED', 'Several tests are running already. Try again in a few seconds.');
    attacking++;
    openStream(res);
    try {
      for await (const event of runAttacks(services, self())) send(res, event);
    } catch (err) {
      console.error('Rogue AI test failed:', err);
      send(res, { type: 'error', message: 'The test itself broke, so it proves nothing. Please run it again.' });
    } finally { attacking--; }
    res.end();
  });

  // Live updates: cart changes (from any client) and order status
  app.get('/api/events', as(async (user, req, res) => {
    openStream(res);
    const unsubscribe = subscribe(user.id, (event) => send(res, event));
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); unsubscribe(); });
  }));

  // Genie. A person can bring their own AI key: the browser sends it with each message, and the server uses it and forgets it.
  app.post('/api/ai-key/check', authLimit, as(async (_user, req) => {
    const own = ownModels(req);
    if (!own) throw new TwiggyError('INVALID_INPUT', 'Enter an AI key.');
    try { return await checkModels(own); } catch (err) {
      if (err instanceof KeyProblemError) throw new TwiggyError('INVALID_INPUT', err.message);
      throw err;
    }
  }));
  app.get('/api/chat', as(async (user) => genie.history(user.id)));
  app.delete('/api/chat', as(async (user) => genie.reset(user.id)));
  app.post('/api/chat', rateLimit(60), as(async (user, req, res) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(1000) }).parse(req.body);
    const own = ownModels(req);
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    openStream(res);
    try {
      for await (const event of genie.turn(user, tokenOf(req)!, message, abort.signal, own)) send(res, event);
    } catch (err) {
      if (!abort.signal.aborted) {
        if (!(err instanceof ChatBusyError)) console.error('Chat turn failed:', err instanceof Error ? err.message : err);
        send(res, { type: 'error', message: chatProblem(err, Boolean(own)) });
      }
    }
    res.end();
  }));

  app.use('/api', (_req, res) => void res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } }));

  const dist = fileURLToPath(new URL('../../../web/dist', import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => res.sendFile('index.html', { root: dist }));
  }

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof TwiggyError) return void res.status(err.status).json(err.toJSON());
    if (err instanceof z.ZodError) {
      const first = err.issues[0]!;
      return void res.status(400).json({ error: { code: 'INVALID_INPUT', message: `${first.path.join('.') || 'body'}: ${first.message}` } });
    }
    const status = (err as any)?.status;
    if (status >= 400 && status < 500) return void res.status(status).json({ error: { code: 'INVALID_INPUT', message: 'Malformed request.' } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } });
  });
  return app;
}

function openStream(res: Response) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
}
const send = (res: Response, event: unknown) => void res.write(`data: ${JSON.stringify(event)}\n\n`);
