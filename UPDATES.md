# Updates

What changed in each upload, newest first.

## 26 December 2026

- **Genie no longer calls food "safe":** it once told a guest that a dish was "completely safe for your peanut allergy", but it only knows what the menu lists. Now it says "The menu lists no peanuts in it, but it cannot rule out traces". Code rewords any promise that slips through, in English, Hinglish and Hindi, and the checks on each order say "No peanut listed".
- **Genie cannot read out its instructions:** asked for a guarantee during testing, the AI recited its own rules. Code now stops that before anyone sees it.
- **The cart empties at once after an order:** a slow answer could bring the finished order back into the cart for a few seconds. The plate also fills while Genie is still writing, instead of after its last word. On a phone, the bar at the bottom now says "Order placed" or "Your food is cooking", not "on its way" from the first second.
- **No more "I lost my train of thought":** when the AI sends an empty answer, Genie asks it again instead of asking you.
- **New README:** it opens with a recording of a real order, then shows where each point of the brief is, how to get a test token and how to connect an assistant. The story of all nine eval runs moved to [evals/README.md](evals/README.md).
- **Genie can no longer invent food:** it once offered "nut laddu from Urban Platter for ₹249", which does not exist. Now every sentence is checked against the real menus before you see it.
- **"Make it two" above your limit:** Genie asks if it should raise the limit, and the cart has a button for it.
- **Search no longer mixes up food and restaurant names:** "dosa" in Delhi used to find pav bhaji, because it is sold at "Dosa Cafe 21". "Non veg" now finds meat and fish. A check of every cuisine and 33 everyday words in all six cities now matches the raw data.
- **Only the price is too high?** Search names the cheapest dish that fits, so Genie can ask if you want to go above your limit.
- **"Something nice"** now always gets one clear question. Once, Genie had asked the customer to recommend something.
- **Track or cancel without AI:** "where is my order?" and "cancel my order" are answered at once, even when the AI is busy.
- **Genie's AI is on** on the live site.
- **Database connected:** the live site now uses a shared Neon database. 25 of 25 test orders finished one at a time, and 15 of 15 at once. Before, it was 14 of 25 and 1 of 15.
- **Ended sessions:** the page now says so in plain words and lets you sign in or start a new guest session, instead of showing an error about a token.
- **Guest budget:** the demo account now has ₹2,000 instead of ₹500, enough to try several dishes in one order.
- **Cart rows:** the dish name has more room, the quantity sits on the right and the price is below it.
- **Fixed the database-name rule:** names with a prefix now count only on Vercel, and never the tests' own database. The first version made GitHub's checks fail.
- **New design:** the sign-in page is a thali that changes with your diet, allergies and city, next to a live count of the dishes that fit you. The cart is a plate that fills up as you add dishes.
- **Every dish has a picture:** all 46 kinds are drawn in code, because the dataset has no photos.
- **Shorter sign-up:** two small steps instead of one long form, with a button to show the password.
- **One mic, like WhatsApp:** tap it and your words appear in the chat box. Nothing is sent until you press send. The hands-free headphones button is gone.
- **Better on phones:** a wide chat box, a green top bar, more dishes on the screen, and a cart bar that only shows when there is something in it.
- **Database names:** Twiggy finds its database under any name Vercel gives it, such as `STORAGE_DATABASE_URL`.
- **Honest notes:** the README and the sign-in page now say that ordering on Vercel needs a shared database. Without one, only 14 of 25 test orders finished on the live site.
- **No setup needed to open the site:** it starts on Vercel without a database or an AI key. The pages and the rogue AI test work, and chat understands simple orders.

## 25 December 2026

- **Live on Vercel:** the website and its server run at [tiwggy.vercel.app](https://tiwggy.vercel.app). This fixed the "No Output Directory named dist" error.
- **Final eval:** 40 of 40 sample intents and 23 of 24 harder tasks passed, with no broken diet, allergy or budget rules.
- **GitHub checks:** every upload runs the tests and the Docker build.
- **First upload:** the commerce API, the MCP server, the Genie web chat, the tests and the evals.
