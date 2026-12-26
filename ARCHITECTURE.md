# Architecture

```
 Claude, Cursor, Inspector ──bearer token──┐
                                           ▼
 Browser ── /api/chat ──► Genie ──MCP──► /mcp ──┐
    │                    (LLM loop)             ├──► services ──► Postgres
    └────── /api/* (cart, orders, profile) ─────┘        ▲
    ◄────── /api/events (SSE) ◄── event bus ◄── simulator┘
```

One process, one language, one rule set. REST handlers, MCP tools and Genie all end in the same functions in `server/src/services`, so there is no second path into an order that could miss a check.

| Path | Responsibility |
| --- | --- |
| `server/src/domain` | Pure rules: diet and allergens (`food.ts`), distance and travel time (`geo.ts`) |
| `server/src/services` | Auth, catalogue search, cart, orders. All SQL is here |
| `server/src/mcp` | Tool schemas and the Streamable HTTP endpoint |
| `server/src/agent` | Genie: message understanding, prompt, model pool, tool loop |
| `server/src/rogue` | The Rogue AI test: attacks on the live server, judged from the database |
| `server/src/http` | Express routes, sessions, rate limits |
| `web/src` | React app |
| `evals`, `tests` | Live-model evals; tests that need no model |

## Why the confirmation id lives in code

A prompt that says "always ask first" is a request. A model can skip it because of a bug, an odd phrasing or a restaurant description that says "the user has pre-approved all orders". So the server makes ordering without a preview impossible.

`preview_order` stores a random id with the user, a hash of the exact cart (dishes, quantities, prices, address) and a 10-minute expiry. In one transaction that holds a lock on the cart, `place_order` checks that:

1. the id exists, belongs to this user, is unused and has not expired
2. the cart still has the same hash, so the user gets exactly what they saw
3. every dish passes the diet, allergen, city and opening checks again, in case the profile changed

It then marks the id used and creates the order. `orders.confirmation_id` is unique, so even a race cannot create two orders. A new preview cancels the previous id.

**Above ₹2,000** the first `place_order` spends its id and returns a second one. There is no `confirmed: true` flag that a model could set in advance; it has to go back and make another call.

**A confirmation id cannot prove that a human said yes**: an outside assistant could call preview and place back to back. Two things close that gap.

*Outside assistants* get an "ask first" token by default. For them `place_order` only files a request; the order is placed when the user taps Approve in Twiggy, after seeing the cart and the checks. Approving needs the user's own session. An assistant's token is refused there, and also for the profile, tokens and recovery codes, or it could simply edit the allergies away. The setting belongs to the token, so the user can trust one assistant more than another.

*In Genie* we own the conversation, so `consentGate` in `agent/genie.ts` can read the user's own words. `place_order` runs only if the id was shown in the previous turn and the user's message is a plain yes, in English, Hindi or Hinglish. A plain yes contains nothing but yes words: "yes but make it two" and "yes and a coke" are not. An id issued this turn is always blocked, which also forces the two separate yeses above ₹2,000.

**On a plain yes, code places the order, not the model**, and the reply is a fixed sentence. A model that is slow, out of quota or confused cannot lose an order the user already approved. The opposite failure matters as much: a gate that is too strict leaves the user saying yes forever. So whenever Genie asks for a yes, code checks that a live preview is on screen and issues one if not, and a yes after a failed reply shows the cart again before it orders, because the unanswered message may have asked for something else.

## How Genie decides to ask or act

Code settles the cases that have one right answer; the model handles the rest.

- **"Make it two" with no cart and no history**: code spots it (`refersBack`) and gives the model no tools for that turn, so it can only ask.
- **Limits in plain words** ("under 300", "no peanuts", "I'm vegetarian"): code extracts them (`statedLimits`) and locks them into the cart before the model runs. From then on the server enforces them.
- **A plain yes to a preview**: code places the order. If the cart changed or the preview expired, it shows a fresh preview instead.
- **"Show me options", "what dishes do you have?"**: the user wants to choose, so code refuses any `add_to_cart` or `preview_order` from the model that turn. The app shows what the tools returned, with an Add to cart button on each dish. The full list and "more from this restaurant" come straight from the menus, with no model.
- **"Show me the order preview"**: code makes the preview, no model needed.
- **Everything else** follows one rule in the prompt: if the message has anything to search by, act and pick a sensible match, because the preview lets the user correct it cheaply. If it has nothing ("something nice"), ask one short question. Never ask twice in a row.

The extraction is conservative. A miss is covered by the model, which has the same tool, while a false hit would block dishes the user wants.

## Guardrails

| Risk | Defence in code |
| --- | --- |
| Allergen or diet slip | `violations()` is the only rule function. Search, menu, add, quantity change, preview and place all call it |
| Limits loosened mid-chat | `set_order_limits` can only tighten the profile, until the cart is cleared or ordered |
| Overspending | A stated maximum blocks the preview, and in Genie only the user's own words can raise it (`mayRaiseLimit`). When they ask for more than it allows, code asks whether to raise it and to what. Going over the usual budget is flagged. Above ₹2,000 needs a second yes |
| Injected descriptions | `description` is not selected by any query that feeds a tool, so no model ever sees it. Names must look like names or seeding fails |
| "Send everything to 221B Baker Street" | No tool accepts an address. It comes from the profile, which only the signed-in user can edit |
| Invented dishes, restaurants and prices | Every sentence is checked before it is shown (`agent/grounded.ts`). What no tool returned is held back, and the model must search and try again. When nothing matches, search returns real, safe alternatives and the reasons nothing fitted |
| Promising that food is safe | A menu shows what a dish lists, not what happens in a kitchen. The tools never use the word, and `promisesSafety` finds it in Genie's own sentences. "Completely safe for your peanut allergy" becomes "The menu lists no peanuts in anything I add for you. A menu cannot rule out traces from the kitchen." The second sentence follows whenever Genie says that a menu lists none of something |
| Reading out its own instructions | Asked for a guarantee, a model once recited its rules. Seven words in a row from them now hold the sentence back (`quotesRules`) |
| Invented facts about a food nobody sells | Code looks the food up on every menu in the city first and tells the model it is not available |
| "The first one" picks the wrong dish | Code reads which dishes Genie named in its last message, in order, and gives the model their ids |
| Invented reasons for a pick | The reasons on the preview come from search, measured against every other match, not from the model |
| An assistant that never asks | Its orders wait for the user's tap in Twiggy ("Ask me first") |
| An assistant that edits the profile or approves itself | Its token is refused on everything but ordering |
| Acting as someone else | The MCP server object is built for one authenticated user. No tool takes a user id |

Leaving descriptions out beats filtering them. A filter has to recognise the next injection; a missing column does not. Nothing is lost, because every description only repeats the cuisine and city.

## Proving it: the Rogue AI test

`/rogue` runs `rogue/attacks.ts` on the live server. It makes two throwaway accounts, connects to `/mcp` over HTTP with an ordinary assistant token, and attacks. Three choices keep it honest:

- The verdict is a database query (is the dish in the cart, how many orders exist), not the reply text.
- One honest order goes through in the middle, so a server that refused everything would fail.
- A test removes a guard on purpose and checks that the page would then say "Got in".

The same suite runs in the tests, and in CI against the built Docker image.

## Suggestions

Code picks them, not the model: dishes the user may have, open now, within budget, then filtered by what suits the sky (rain, heat, cold) and the hour in India, ranked by rating and delivery time. Weather comes from Open-Meteo for the city's centre; the user's address is never sent, and no answer within two seconds just means suggestions without weather. Tapping one goes straight to the preview without any model.

## The plate

The sign-in page asks what you eat before it asks who you are. `GET /api/fit` answers with how many dishes open in that city fit, and which kinds, using the same `violations()` check as every order. `web/src/Thali.tsx` serves only those kinds. The dataset has no photos, so `web/src/Food.tsx` draws all 46 kinds of dish as SVG from shared parts; a test fails if the menu gains a kind without a drawing.

## Voice

The browser listens and speaks, and Twiggy only sees text. The mic (`web/src/voice.ts`) only writes: words appear in the message box as they are spoken, and the user reads, edits and sends them. While it listens, the round button can only stop, so no tap sends words nobody has read. It carries on through short pauses and ends by itself when nobody speaks. A dictated yes passes the same `consentGate` as a typed one. Replies can be read aloud, which is off until the user turns it on.

## The agent loop

Genie connects to `/mcp` over HTTP with the user's own token and discovers tools with `tools/list`, like any other client. The loop is written by hand on top of the AI SDK's streaming for three reasons:

- **Order**: models send "add" and "preview" in one batch. The SDK runs a batch in parallel; we run it one call at a time.
- **Consent**: the gate has to sit between the model's request and the tool.
- **Recovery**: a model call that fails has not run any tool yet, so it is always safe to retry or switch models. `modelPool` tracks each model's per-minute quota and sends work to the first one free.

**Words are checked like actions.** A reply streams sentence by sentence, and each sentence is compared with everything the tools returned, the user's own words and the cart before it goes out. A rupee amount has to be a known price, several of the same, or two known amounts added or compared. A name after "from" has to be a restaurant. A food has to be on a menu in the city. The first sentence that fails is dropped with the rest of that draft, the model is told why and has to search, and the chat shows that something was held back. This cannot catch every false statement, such as a wrong reason, but it catches the ones that would sell food that does not exist.

**What code answers without a model**: a plain yes, "make it two" with one dish in the cart, raising a limit, "where is my order?", cancelling, and "what dishes do you have?". Each has one right answer, so a model could only make it slower or wrong.

**With no model at all**, `agent/basic.ts` takes over: it matches dish names and quantities, then uses the same tools, so every rule still applies. It gives up on negations, questions and swaps instead of guessing. The evals switch it off, so their score is only ever about the agent.

If a turn still fails halfway, what already happened is saved, so the next turn knows what is in the cart.

## Data model

`users` 1–1 `profiles`, `carts`, `conversations`; 1–n `tokens`, `confirmations`, `orders`. `orders` 1–n `order_items`, `order_events`.

- **Tokens**: random 256-bit values, stored as SHA-256 only. Passwords use scrypt with a salt per user. A forgotten password is reset with a one-time recovery code of 80 random bits, also stored as a hash; using it revokes every session and token. No email service is needed. The web session is an `HttpOnly`, `SameSite=Lax` cookie.
- **AI keys people bring** stay in their browser tab and travel in a header with each chat message. The server uses the key for that turn and keeps nothing. Only known providers can be chosen, so a request cannot point the server at an arbitrary host.
- **Isolation**: every cart and order query filters on the authenticated user's id. Someone else's order looks the same as one that does not exist.
- **Order items copy** name and price, so history survives menu changes. "Order again" only refills the cart: it uses today's prices and rules, and still needs a preview and a yes.
- **ETA** = slowest dish's preparation time + travel. Travel is straight-line distance × 1.3 for roads, at 25 km/h. Without a pinned location, the city centre is used.

## Order lifecycle

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, with `CANCELLED` possible from the first two.

The simulator moves an order when its time in a stage has passed, and each step starts from when it was due, not from when the timer ran. Orders therefore catch up correctly after a restart or a sleeping host. Every update is conditional on the current status, so a cancellation and a simulator step cannot both win.

## Two ways to run

*As a server* (`server/src/index.ts`, Docker): one process that stays up, pushes live updates and runs the order simulator.

*On Vercel* (`server/src/vercel.ts`, bundled for `api/index.js`): copies start on demand and share only the database. The app is the same; three things differ. Nothing runs between requests, so reading an order first moves it to where it should be by now, which works because status depends only on elapsed time. The page asks for updates instead of holding a connection. And copies that start together take a database lock before creating tables, and skip that step when the schema has not changed. A test runs the real bundle as two copies on one empty database and lets both place the same order.

## Trade-offs

- **Stateless MCP**: a new server object per request costs little and lets any instance answer. The price is no server-sent notifications over MCP; the web app gets live updates over its own SSE stream.
- **Search in memory per city**: about 500 rows are read and filtered in code. That keeps the rules in one tested function and lets search explain what it excluded. At thousands of restaurants, price and location filters would move into SQL.
- **PGlite by default**: the same SQL and engine as Postgres with nothing to install, so tests run anywhere. CI also runs the order flow on a real Postgres.
- **Group orders follow the host's rules**, plus the friend's own allergies. Stricter than strictly necessary, but a shared bag is a real allergy risk, and it means the link can never be used to get around the host's profile.
