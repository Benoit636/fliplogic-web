# Appointments from vehicle posts

*Version française : [`RENDEZ_VOUS.md`](RENDEZ_VOUS.md).*

Every vehicle in inventory has its own **booking link**. The customer taps the link in the post, fills in a short
form (French or English), and the request arrives:

- by **email** to the sales manager (with the stock number);
- in the **Appointments** view in Dealer Social, with the status **Request received**, then
  **Appointment confirmed** once you have called the customer.

Works **without the D2C feed and without a CRM**: a vehicle typed in by hand gets a link like any other.

---

## 1. Setup (once)

| Step | Who | Where |
| --- | --- | --- |
| The app is online at a public **https** address | Platform owner | Render (or another host), see [`DEPLOY.md`](DEPLOY.md) |
| `APP_URL` = that exact address (the booking links use it) | Platform owner | Server environment variables |
| Email sending: `RESEND_API_KEY` and `EMAIL_FROM` | Platform owner | Server environment variables |
| Sales manager's email address | Dealer Admin | **Accounts & Settings → Appointment requests are emailed to** |
| Automatic link in Facebook posts (on by default) | Dealer Admin | **Accounts & Settings → Add a “📅 Book a test drive” link…** |
| Privacy policy completed (legal name, address, email) | Platform owner | The `/privacy` page (the form links to it) |

**Email (Resend).** Without a key nothing is sent: the email is only written to the server log, and the request
shows “⚠️ email not sent”. To send to any address, Resend requires a **verified domain** (a few DNS records added by
whoever manages the domain). Without a verified domain, Resend only sends to the Resend account's own address, which
is enough for a first test.

If no address is entered in Settings, requests are emailed to **every Dealer Admin**.

---

## 2. Create a post with the booking link

1. **The vehicle must be in inventory.** If it isn't: **Inventory → + Add vehicle**, enter at least the year, make,
   model, price and stock number, and save. The link is created automatically.
2. **Create Post** → under *Or start from a vehicle in stock*, type the stock number and tap the vehicle.
3. Choose the goal (Fresh Arrival, Price Drop…), check the details, add photos → **Create my post**.
4. Check the Facebook caption: its last line is
   `📅 Book a test drive: https://…/rdv/…?src=facebook`
   (in English, in French, or both, depending on the language you chose).
5. **Approve** (Dealer Admin), then **My Posts → Ready to post**: **Copy caption**, **Save image**, post it on the
   **test Facebook Page**, then **I posted it**.
6. Open the post on Facebook and tap the link: the form must show the right vehicle.

**Instagram**: links in Instagram captions can't be tapped. In **Inventory**, tap **📅 Booking link** on the
vehicle → **Copy for Instagram**, then add the link to a **story** with the **Link** sticker. (The Instagram version of
the link tells you the request came from Instagram.)

**Messenger, email, text**: same button → **Copy other link**.

A **sold** vehicle, or one removed from inventory, no longer gets the link in new posts, and its form says the vehicle
is no longer available and shows your phone number.

---

## 3. Follow up on requests

1. An email arrives: *Demande de RDV / Appointment request – #800205V – 2022 Acura TLX Premium*, with the
   customer's name, phone, email, preferred time and language.
2. In Dealer Social: **Appointments** (the number next to it = requests to handle). Tabs **Request received**,
   **Confirmed**, **All**.
3. Call the customer (tap the number). Once you've agreed on a time: **Confirm…** → enter the agreed date and time
   (Moncton time) → **Mark confirmed**. Your name and the time are recorded.
4. Mistake? **Back to received**. A useless request, or a customer asking for their data to be erased: **Delete**.

Only **Dealer Admins** see the Appointments view and customer details. Dealer Staff create posts but don't see the
requests.

---

## 4. Privacy (PIPEDA and CASL)

- The customer must tick “… may contact me … about this request”. Without it, nothing is sent.
- A **second, optional box** lets them receive offers by email. Only send offers when the request shows
  **OK for offers**.
- The exact consent text is stored with each request, with the date and time.
- Requests are **deleted automatically after 12 months** (`APPOINTMENT_RETENTION_DAYS` to change it).
- Requests are part of the data export (**Accounts & Settings → Export everything**).

Have your compliance manager review the consent text and the privacy page before going live with customers.

---

## 5. If something doesn't work

| Problem | Check |
| --- | --- |
| No 📅 line in the caption | Was the post created **from an inventory vehicle**? Is “Add a 📅 … link” ticked? Is the vehicle available (not sold)? |
| The link opens an error page | Is `APP_URL` the right public address? Was the vehicle deleted? |
| “⚠️ email not sent” on the request | Is `RESEND_API_KEY` set? Is the sending domain verified at Resend? Check the server log. |
| The email lands in junk | Add the sending address to Outlook's safe senders; verify the domain at Resend (SPF/DKIM). |
| The customer sees “Too many attempts” | More than 20 submissions in 15 minutes from the same connection (anti-robot protection). Wait 15 minutes. |

---

## 6. 7-day test plan (test Facebook Page only)

Nothing is posted on Volkswagen Moncton's real Page during this test. Log every try in a table
(date, device, language, vehicle, result, problem).

| Day | Test | Passes if… |
| --- | --- | --- |
| **1. Setup** | App online, `APP_URL` and email set up, sales manager's address entered. Add **3 vehicles by hand** (no CSV, no feed). Open each **📅 Booking link → Open the form**. | All 3 forms open with the right vehicle. A test request makes an email arrive. |
| **2. Links in posts** | 3 posts on the **test Page**: one in French, one in English, one bilingual. Tap each link from the Facebook app on **iPhone** and **Android**. One test Instagram story with the link. | The form opens in Facebook's and Instagram's built-in browsers, with the right vehicle, in both languages; nothing runs off the screen. |
| **3. Requests and emails** | **10 requests** sent by colleagues (French and English, phones and a computer, store Wi-Fi and cellular data). | 10 of 10 in **Appointments**; 10 of 10 emails received within 2 minutes, not in junk, with the right stock number and time. |
| **4. Statuses** | Confirm 5 requests with a different time than requested; leave the other 5. A second Dealer Admin checks from their side. | Tabs and counter are right for both people; the confirmed time and who confirmed are correct. **Back to received** works. |
| **5. Edge cases** | Submit without ticking consent, with a phone number without area code, an invalid email, a past date, a date 3 months out; mark a vehicle **Sold** and open its link; tap **Send** twice; change one letter of the link. | Each case is refused with a clear message in the right language; the sold vehicle shows “no longer available”; the double submit creates one request and one email; the changed link says “not valid”. |
| **6. Access and data** | Log in as **Dealer Staff**; restart the server; delete a request; run an export. | Staff don't see Appointments; nothing is lost on restart; the deleted request is gone; the export contains the requests. |
| **7. Review** | Read through the test log; count the problems. | Links 100%, emails 100%, statuses 100%. **Decision**: move to the real Page only with Benoit's explicit approval, after the platform owner unlocks it. |
