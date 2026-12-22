# Down Town Kayalpattinam: Online Ordering

Customers order from their phone (delivery, takeaway, or dine-in via a table QR code), pay online or at the counter, and the order appears instantly in the admin panel with a sound alert.

## Run it

```bash
npm install
cp .env.example .env      # then edit .env
npm start
```

- Customer site: http://localhost:3000
- Admin panel: http://localhost:3000/admin (password from `ADMIN_PASSWORD`; the default is `downtown123`)
- Dine-in for a table: http://localhost:3000/?table=5

Requires Node.js 22.13 or newer. The database is a single SQLite file at `data/downtown.db`, created and filled with the menu on first run.

## How an order flows

1. The customer picks Delivery, Takeaway or Dine-in, adds items, and enters a name and phone number (plus an address or table number).
2. They pay by **GPay / UPI** and enter the transaction ID. Delivery orders can also choose **cash on delivery**; takeaway and dine-in are always paid by UPI first.
3. UPI orders reach the kitchen after the customer enters the transaction ID (the kitchen checks it in GPay). Cash-on-delivery orders go through straight away.
4. In the admin panel the order rings under **New**. Staff move it through **Accept & cook → Ready → Out for delivery / Served / Picked up**, and can print a KOT.
5. The customer's tracking page updates live at each step.

## Admin features

- Live order board with an alert sound, browser notifications, and late-order highlighting
- One-click KOT and bill printing (80 mm thermal format)
- Menu editor: change prices, mark items sold out, add or delete items, set veg/non-veg and tags
- Store switch (open/closed) and delivery switch, delivery fee, free-delivery threshold, minimum order, GST %
- Sales view: today's orders, revenue, online share, top items, and order history for 7 or 30 days
- Table QR links (`/?table=N`)

## Going live (checklist)

1. **Razorpay account** (razorpay.com): needs PAN, a bank account and GST/business proof. Put the live keys in `.env`. Without keys, online payment runs in **demo mode**.
2. **Hosting**: any Node host with a persistent disk, such as Railway, Render (with a disk), a small DigitalOcean or Hostinger VPS (about ₹400–800 a month), or a ₹0 Oracle free-tier VM. HTTPS is required for Razorpay.
3. **Domain**: for example `downtownkayalpattinam.in` (about ₹600 a year).
4. Set a strong `ADMIN_PASSWORD` and `SESSION_SECRET`.
5. Print table QR codes from the links in **Admin → Settings** (any QR generator works).
6. Keep the admin panel open on a tablet or old phone at the counter, with the volume up.
7. Back up `data/downtown.db` daily.

## GPay / UPI direct payments (no gateway, no fees)

1. Install **Google Pay for Business** and get your merchant UPI ID (e.g. `downtown@okaxis`).
2. Admin → **Settings** → *GPay / UPI* → enter the UPI ID → **Save UPI**.
3. Customers now see **GPay / UPI** at checkout. On phones it opens their UPI app with the amount filled in; on laptops it shows a QR code.
4. After paying they tap **I've paid** (optionally with the 12-digit UTR). The order arrives in the kitchen marked **UPI · CHECK YOUR GPAY**.
5. Check the money arrived in your UPI app, then press **₹ Paid** on the order.

Clear the UPI ID to switch this option off.
