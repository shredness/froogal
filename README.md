# froogal

Family grocery list that splits items between local stores by unit price.

The family adds to one shared list. Froogal compares each item across your stores using prices you bring in (receipts and photos of them, shelf tags,
Amazon order history, a pasted product page, an open price database, or typed by hand) and shows what to buy where.
It runs in the browser, installs to a phone's home screen and keeps working in the store without a signal.

## Rules it follows

- A named brand is matched only to that brand. A generic name may go to any brand you have approved.
- Words are never dropped to force a match; unsure lines are left for you to pick.
- Stores are compared by unit price. If sizes cannot be compared, no winner is chosen.
- The newest price seen at each store is the one compared, whatever order prices arrive in.
- An old price still counts but is marked: after 90 days, or 30 for perishables.
- Sale prices count through their end date; one saved without an end date counts for 14 days. Digital coupons count only once marked clipped.
- Savings are the winning pack quantity priced against the next-cheapest store.
- A size typed on a line ("yogurt 32oz", "1 gal milk") is ignored when matching, so it never sends the line to "Needs a look".
- Optional, on the **Stores** tab: a limit on how many stops a trip has.
- Optional, on the **Stores** tab: a stop that saves less than a set amount is dropped, and its items go to the next-cheapest stop you are visiting anyway. A store that is the only place to buy something is always kept.
- Optional, on the **Stores** tab: a perishable pack much bigger than the smallest pack on offer is judged by its full price, so a warehouse pack you will not finish does not beat a normal size.

## Develop

Needs Node 24.

```
npm install
npm run dev:server   # API on :8080, prints the first sign-in link; data goes in ./data
npm run dev          # app on :5173
npm test
npm run build        # type check and build; then `npm start` serves it on :8080
```

When you change the app icon, give the PNG files new names in `public/`, `index.html` and the manifest. Chrome on Android ignores a new picture at an old address.

## Deploy

Pushing to `main` runs the tests, then builds `ghcr.io/shredness/froogal` (`:latest` and the commit SHA). Pull the new image with your container manager.
Pull requests run the tests and build the image without publishing it.
Recreate the container after pulling; a pull alone keeps the old one running. Phones and browsers then switch to the new version by themselves
the next time the app is opened or brought back into view, once no dialog is open and nothing is half typed.
After the first build, check that the package is public (or give the host registry credentials).

The container has no network. The reverse proxy reaches it through a socket file, so a broken-into app
cannot connect to the host, the LAN, other containers or the proxy itself.

1. Create the folders and give them to the container user: `mkdir -p DATA_DIR/run && chown -R 99:100 DATA_DIR`.
2. Start the stack from [deploy/froogal.yml](deploy/froogal.yml) with values from [deploy/froogal.env.example](deploy/froogal.env.example).
3. In the reverse proxy's own stack, mount only the socket folder: `DATA_DIR/run:/froogal-run`.
4. Add the DNS record and certificate name, then the site from [deploy/swag](deploy/swag).
5. Open the one-time owner link printed in the container log. It is valid for 48 hours; restarting prints a new one until there is an owner.

The server reads four settings. The image and the example stack set them for you:

| Variable | Default | Purpose |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:8080` | Address used in sign-in and invite links |
| `DATA_DIR` | `./data` (`/data` in the image) | Folder for the database. In `froogal.env` the same name is the host folder mounted there |
| `SOCKET_PATH` | unset | Listen on this socket file instead of a port |
| `PORT` | `8080` | Port, when `SOCKET_PATH` is unset |

## Everyday

- Invite someone from the **Family** tab. The link names that person, works once, expires after 48 hours,
  and needs a 6-digit code that you tell them separately. Five wrong codes destroy the invite.
- Each person is a **coordinator** or a **runner**. Coordinators build the list from their phone and press **Ready for the run**.
  Runners also look up prices, keep the price book and stores, finalize the split and tick items off while shopping.
  The owner is always a runner and can change anyone else's role on the **Family** tab. People who joined before roles existed are runners.
  A runner sees which lines are new since they last opened the list.
- In the store, a runner ticks items off (it works with no signal and syncs later). **Not here** moves an item the shelf did not have
  to the next-best store, staying within the stops you are already making when a stop limit is set. Reopening the list forgets those.
  The screen stays on while a finalized list is open, where the browser allows it.
- An item can wait for **Next week**: type it and press **Add to next week**, or tap a line and press **Move to next week**, even
  mid-trip. It leaves this trip's split and totals, and is on the list when a runner presses **Start a new list**. Anyone can do it.
  Whatever is still unticked at **Done shopping** moves to next week by itself.
- **Re-split unticked** works the split out again for what is left, for example after prices change mid-trip.
- On a laptop the stores' lists sit side by side.
- Add another device of your own from the **Family** tab: type the 8-character code on the new device within 10 minutes.
- Lost the owner's only device: `docker exec froogal node src/server/main.ts recover` prints a sign-in link that works once within 48 hours.
- Back up by copying the data folder while the container is stopped.
- Saved prices are kept: open a price to see its history (up to 50 per item and price list). Deleting an item deletes its history.
- Price books can be imported and exported on the **Prices** tab. See [the sample](deploy/price-book.sample.json).

## Prices from the shelf

**Shelf price** (on the **List** and **Prices** tabs, for runners) saves a price in a few taps while you stand at the shelf:

1. Pick the store. It is remembered for the next item.
2. **Scan barcode**, type its digits, find the item by name, or tap one under **Worth checking**. That list has what
   the shopping list needs and this store has no usable price for, then saved prices that have gone old.
3. Type the price and pack size. Before you save, it says how the unit price compares with your cheapest other store.

A barcode is remembered with its pack size, so the next scan fills both in. An item can have several, since stores sell
different sizes. Labels a store prints for one weighed package are refused, because their digits hold that package's price.
For things sold by weight, enter the price per lb with a size of 1 lb. Scanning happens on the phone and works with no signal.
The camera needs the site to be on HTTPS.

After a price changes mid-trip, press **Re-split unticked** to use it.

### Old prices

The **Prices** tab shows what each item last cost you and marks prices to recheck; **Recheck old prices** lists only those.
On the shopping list, a line is marked **old price** when an old price helped decide where it goes.

## Prices from a store's website

For when you are not at the shelf. You look the price up yourself, in your own browser and signed in to your own account:

1. In **Shelf price** (pick the store first), or on an item in the **Prices** tab, press **Check at** and the store. Its search results for the item open in a new tab.
2. Open the product, select all, copy, and go back to Froogal.
3. Paste into **Paste a product page**. Froogal finds the line naming the item, fills in the price and pack size, and shows
   what it read. A price marked down is filled in as a sale. Nothing is saved until you check it and press **Save price**.

The pack size comes from the unit price the page prints (such as "$0.15 / Ounce") and the size in the product's name.
Website prices are saved as **Website**. costco.com prices can differ from the warehouse, so when another store beats one,
the list says to check the Costco shelf.

Costco, Stop & Shop, Amazon, Walmart and Target links are built in. For any other store, or if a site changes, press
**Website search** on the **Stores** tab (runners only): search the store's site for "milk" and paste the address of the results.

Froogal never opens or reads the store page itself and never asks for your store password. It sees only the text you paste, which stays on this device.

## Prices from receipts

Froogal never signs in to a store. You bring the receipts.

1. On the **Prices** tab, press **Import receipts** and pick the store.
2. For a paper receipt, take a photo: flat, in good light, with the whole width in the picture. For a long one take several from
   top to bottom, overlapping by a few lines; they are joined until the total is reached. The photo is read on this device and
   is not kept or sent. Every line can be corrected, doubtful ones are marked **check this**, and the lines are added
   up against the printed total. The total cannot catch a misread pack size, so glance at those.
   The photo reader is about 7 MB and loads the first time you use it.
   Or choose the receipt PDFs from your store account (Costco: **Orders & Purchases**, then **Warehouse**), as many as you like at once.
   A file holding several receipts is split into one per receipt. A saved web page or pasted text works too.
   Files are read on this device; the PDF reader is part of Froogal and loads only when needed.
3. Check what it read. Each receipt's date comes from the receipt; fix any marked **needs a date**. Then **Save receipts**.
4. **Receipt items** lists every product the receipts named, with its price a pack. Whenever you like, **Create item** adds it to
   the price book, named from the receipt (Costco's "KS" becomes Kirkland) with the pack size the description prints,
   or **Create items for all** does every new one at once. **Pair with…** ties it to a line on the shopping list or an existing item instead.
   Something sold by weight ("1.23 lb @ 0.59 /lb") is priced per lb.
   A pack size can be added later; until then the item has a price but no unit price.
   Products you do not compare, such as bags, can be skipped. A paired product prices its item from every later receipt.

A receipt price is the price per pack before instant savings; the savings count as a sale on that day only.
An older receipt never replaces a newer price, so loading past receipts is safe. Each receipt is kept on the server,
once even if it is brought in twice, for spotting what the family buys again and again.

### Amazon

Amazon has no receipt PDFs to save, but it will send your order history. On amazon.com go to **Account**, **Manage your data**,
**Request your data**, choose **Your Orders**, and confirm the email. Amazon emails a link when the file is ready (usually hours).
Add a store named **Amazon** on the Stores tab, then choose the ZIP (or the `Order History.csv` inside it, called
`Retail.OrderHistory.1.csv` in older ZIPs) in **Import receipts**. Each order becomes one receipt and the ASIN is the product
code. By default only the last year, only Amazon's Grocery department and only items whose title gives a pack size are read;
cancelled and undelivered lines and orders in another currency are always left out. The pack size is read from the title
("1.4 Ounce, 12 Count" is 16.8 oz, "One Medium" is 1 ct) and written at the end of the short name. Loose produce with no size
in its title ("Red Onion") is left out while **Only items with a pack size** is ticked. To see buying patterns over years,
set **Orders from** further back. Whole Foods in-store
purchases are not in this file.

For a current price, see [Prices from a store's website](#prices-from-a-stores-website).

## Staples

**Staples** on the List tab reads every receipt brought in (Costco, Amazon order history, any store) and lists what was
bought on three or more days, typically no more than six months apart, with how often and when it is next likely needed.
Products paired with the same price-book item count together across stores, and orders a few days apart count as one.
Ones that look due and are not on the list are ticked; **Add ticked to the list** adds them. Nothing is added on its own.
Anything not bought for three of its usual gaps (or a year) moves under **No longer bought**.

## Past lists

**Past lists** on the List tab shows every finished list, newest first: what was on it, the store each item was bought at, who
got it, and the prices the list had. Anyone in the family can open it. **Add** puts one item on the list again and **Add all
again** the whole list, skipping what is already there; once the list is finalized they go to next week's instead. A list is
kept from **Done shopping** on. Reopen it and it is the current list again. Items moved to next week show on the list they end
up bought from.

## Savings

**Savings** on the List tab says what splitting your shopping really saved, per trip and per month. It is worked out from
receipts, not from ticked items, and it is built not to flatter:

- A trip is every receipt within three days of its first one. Bring in the receipts of every store you went to, or the trip looks like a one-store trip.
- What you paid (after instant savings, before tax) is set against buying the same amounts at the **one store** that would have been cheapest for the trip.
  If that is the store you went to, you saved nothing. If one store would have beaten your split, the trip shows what it cost you.
- An item counts only when it is paired with a price-book item, has a pack size, and every store in the comparison has a price for it
  seen within 90 days of that day (30 for perishables). The rest are left out, and each trip says how many and why.
- A store is in the comparison when it has prices for at least 80% of what could be compared, by money spent.
- Another brand of the same product counts as the same thing when both are marked as allowed for generic names. The cheapest is used.
- costco.com prices are not used, since the warehouse is often cheaper.

Open a trip to see every item that counted and both prices. Adding a missing price, size or pairing updates past trips too.

## Compare what you buy

**Compare what you buy** on the Prices tab lists every product your receipts name, priced per ounce (or fl oz, or each) at
every store Froogal has a price for: receipt prices, saved prices and looked-up ones. Products paired with the same item
compare exactly. An unpaired product gets "maybe" prices from other stores' products with at least two name words in common
and the same kind of unit (Amazon often writes milk in oz, so oz and fl oz count as alike here). **Same product** pairs them,
so the split uses both prices from then on. Filters: **Cheaper elsewhere** (biggest saving first), **Staples**, **All**.

## Prices from online sources

On the **Prices** tab, press **Look up prices** on a computer or phone with internet (the server itself has none).
Your browser asks Open Prices for each item that has a **Barcode** (set it in the item), at each of your price lists,
and saves what it finds like any other price, so every phone gets it. It sends no cookies or referrer, only the barcode and roughly where your stores are.
A price list is looked for under its chain name (Costco, Stop & Shop), near the stores you added from the zip code search; a store added by hand is matched by name anywhere.
It takes about a second per item and price list. Then finalize or re-split the list.

### From the command line

The same lookup also runs as a command, through a price book file. On any computer with Node 24 and internet:

1. Export the price book from the **Prices** tab.
2. Copy [deploy/price-sources.sample.json](deploy/price-sources.sample.json) to `private/price-sources.json` (git ignores `private/`).
   Under `stores`, use your price list names (`costco`, `stop-shop`), the store name as it is spelled online, and roughly where you shop.
   Under `items`, you can add or override the barcode on each pack, keyed by the item's `id` from the export. Barcodes saved in the app are used otherwise.
3. `npm run fetch-prices -- --book froogal-prices-….json --sources private/price-sources.json --out found.json`
4. Import `found.json` on the **Prices** tab. Only the prices it found are changed.

Behind a proxy, set `NODE_USE_ENV_PROXY=1` so Node uses `HTTPS_PROXY`.

What it does:

- Prices come from [Open Prices](https://prices.openfoodfacts.org), an open database of prices that shoppers report from shelf tags and receipts at named stores. It asks once a second at most. Its data is under the Open Database License: say where it came from if you share it. Coverage varies a lot by area, so expect some items not to be found.
- Found prices are saved with the source **Price database** and the date they were seen, so the price history shows where they came from.
- A price is never replaced by an older one, and a shelf tag or receipt price you saved in the last 14 days (`keepOwnDays`) is kept. A sale you saved that is still running is kept.
- A price is saved only if it can be compared by unit price. The pack size comes from Open Food Facts, or else from the size you saved. If the item's other prices are by weight and the database lists it by volume (or the other way round), your size is used, or the price is skipped and listed in the report.
- Prices older than 90 days (`maxAgeDays`) are ignored. A reported sale is read as its regular price, since its end date is unknown.

#### Store sign-ins

The fetcher can load store sign-in details for source adapters that need them, but none ships yet: Costco's and Stop & Shop's terms both forbid automated access to their sites.
If one is added, its details are read only on the computer running the fetcher, from a secret file named by `NAME_FILE` (preferred; keep it `chmod 600`) or the `NAME` environment variable.
They never go in the sources file (it refuses them), the repository, the price book or the container, and they are blanked out of everything the fetcher prints.

## License

[MIT](LICENSE): free to use, change and share, with the copyright notice kept. Price and store data keep their own licenses
(Open Prices and OpenStreetMap: Open Database License).
