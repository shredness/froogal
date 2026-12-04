# froogal

Family grocery list that splits items between local stores by unit price.

## Rules it follows

- A named brand is matched only to that brand. A generic name may go to any brand you have approved.
- Words are never dropped to force a match; unsure lines are left for you to pick.
- Stores are compared by unit price. If sizes cannot be compared, no winner is chosen.
- Sale prices count through their end date. Digital coupons count only once marked clipped.
- Savings are the winning pack quantity priced against the next-cheapest store.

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

1. Create the data folder and give it to the container user: `mkdir -p DATA_DIR && chown 99:100 DATA_DIR`.
2. Create the network: `docker network create --internal froogal`.
3. Start the stack from [deploy/froogal.yml](deploy/froogal.yml) with values from [deploy/froogal.env.example](deploy/froogal.env.example).
4. Join the reverse proxy to the `froogal` network in its own compose file, so it survives a recreate.
5. Add the DNS record and certificate name, then the site from [deploy/swag](deploy/swag).
6. Open the one-time owner link printed in the container log.

## Everyday

- Invite family from the **Family** tab. Links work once and expire after 48 hours.
- Lost the owner's phone: `docker exec froogal node src/server/main.ts recover`.
- Back up by copying the data folder while the container is stopped.
- Price books can be imported and exported on the **Prices** tab. See [the sample](deploy/price-book.sample.json).
