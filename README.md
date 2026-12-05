# froogal

Family grocery list that splits items between local stores by unit price.

## Rules it follows

- A named brand is matched only to that brand. A generic name may go to any brand you have approved.
- Words are never dropped to force a match; unsure lines are left for you to pick.
- Stores are compared by unit price. If sizes cannot be compared, no winner is chosen.
- Sale prices count through their end date. Digital coupons count only once marked clipped.
- Savings are the winning pack quantity priced against the next-cheapest store.
- A size typed on a line ("yogurt 32oz", "1 gal milk") is ignored when matching, so it never sends the line to "Needs a look".
- Optional, on the **Stores** tab: a stop that saves less than a set amount is dropped, and its items go to the next-cheapest stop you are visiting anyway. A store that is the only place to buy something is always kept.
- Optional, on the **Stores** tab: a perishable pack much bigger than the smallest pack on offer is judged by its full price, so a warehouse pack you will not finish does not beat a normal size.

## Develop

Needs Node 24.

```
npm install
npm run dev:server   # API on :8080, prints the first sign-in link
npm run dev          # app on :5173
npm test
npm run build        # type check and build; then `npm start` serves it on :8080
```

## Deploy

Pushing to `main` builds `ghcr.io/shredness/froogal`. Pull the new image with your container manager.
After the first build, check that the package is public (or give the host registry credentials).

The container has no network. The reverse proxy reaches it through a socket file, so a broken-into app
cannot connect to the host, the LAN, other containers or the proxy itself.

1. Create the folders and give them to the container user: `mkdir -p DATA_DIR/run && chown -R 99:100 DATA_DIR`.
2. Start the stack from [deploy/froogal.yml](deploy/froogal.yml) with values from [deploy/froogal.env.example](deploy/froogal.env.example).
3. In the reverse proxy's own stack, mount only the socket folder: `DATA_DIR/run:/froogal-run`.
4. Add the DNS record and certificate name, then the site from [deploy/swag](deploy/swag).
5. Open the one-time owner link printed in the container log.

## Everyday

- Invite someone from the **Family** tab. The link names that person, works once, expires after 48 hours,
  and needs a 6-digit code that you tell them separately. Five wrong codes destroy the invite.
- Add another device of your own from the **Family** tab: type the 8-character code on the new device within 10 minutes.
- Lost the owner's only device: `docker exec <container> node src/server/main.ts recover`.
- Back up by copying the data folder while the container is stopped.
- Saved prices are kept: open a price to see its history (up to 50 per item and price list). Deleting an item deletes its history.
- Price books can be imported and exported on the **Prices** tab. See [the sample](deploy/price-book.sample.json).
