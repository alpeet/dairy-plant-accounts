# Accessing Dairy Account Pro on your iPhone

The mobile app is the same server you already run, opened at **`/m`**.
There are two ways to reach it, and they do different things.

---

## A. Right now, on the same Wi-Fi (test only — no link to share)

Your Mac's local address on the current network is **`192.168.100.210`**.

1. On the Mac, make sure the app is running:
   ```bash
   cd "/Users/sushilgautam/Desktop/6+/dairy-plant-accounts"
   npm start
   ```
2. Create the phone account: sign in as **admin** → **Settings → User Management
   → Create New User**, enter a username (e.g. `mobile`), a password of 8+
   characters, and choose **Viewer (read-only — mobile / statements only)**.
   A Viewer can read every report and statement but cannot add, edit or delete
   anything. This same account is carried to the hosted copy by the first publish.

   *Fallback if User Management is unavailable:* run this on the Mac once (the
   server must have started at least once on 1.4.78+ so the role exists):
   ```bash
   node -e "
   const Database=require('better-sqlite3');const auth=require('./shared/auth');
   const db=new Database('data/dairy-plant.db');
   db.prepare(\"INSERT INTO users (username,password_hash,role) VALUES (?,?,'viewer')\").run('mobile', auth.hashPassword('CHANGE-THIS-PASSWORD'));
   console.log('mobile account created');
   "
   ```
3. On the iPhone, connect to the **same Wi-Fi**, open **Safari**, and go to:
   ```
   http://192.168.100.210:3000/m
   ```
4. Sign in with `mobile` / the password you set. Tap **Share → Add to Home Screen**.

> This address only works while the Mac is on, awake and on that Wi-Fi. It is
> **not** usable on the milk route, and it is not a link you can share.

---

## B. A real link that works anywhere (mobile data) — Render

This is the shareable link: `https://<your-app>.onrender.com/m`. It is protected
by the login, so only someone with the `mobile` account can see anything.

### 1. Create the hosted copy (one time, ~10 minutes)

1. Go to **https://dashboard.render.com** → **New** → **Blueprint**.
2. Connect the GitHub repo **`alpeet/dairy-plant-accounts`**.
   Render reads `render.yaml` and proposes the service.
3. Set these environment variables when prompted (or afterwards under
   **Environment**):
   | Variable | Value |
   |---|---|
   | `AUTH_PASSWORD` | a strong password of your own (replace `admin123`) |
   | `MOBILE_SYNC_TOKEN` | a long random string — `openssl rand -hex 24` |
   | `DISABLE_REGISTRATION` | `1` (already in the blueprint) |
4. Instance type: the paid starter (a free instance sleeps after 15 minutes and
   the first tap on the phone then waits ~40 seconds).
5. **Create / Deploy**. When it finishes you get a URL like
   `https://prarambha-account-stock.onrender.com`.

### 2. Create the phone account (on the Mac)

The `mobile` user created in **§A.2** lives in your own database, and every
published snapshot replaces the hosted copy **including its users table** — so
publishing once (step 3 below) carries the account to the host. You do not need
to create it twice, and public sign-up is closed on the host.

Sign in on the host as `admin` with your `AUTH_PASSWORD` only if you want to
verify the service yourself.

### 3. Send your data to the hosted copy

On the Mac, create `.env` in the project folder (it is git-ignored):

```
MOBILE_SYNC_URL=https://<your-app>.onrender.com
MOBILE_SYNC_TOKEN=<the same random string you set in Render>
```

Then publish:

```bash
node scripts/sync/publish-snapshot.js
```

It reads your database only, verifies the copy and uploads it. The phone then
shows "Data as of <BS date>". Re-run it after each day's entries, or schedule it
(launchd / Task Scheduler) for 20:00.

### 4. Install on the iPhone

1. Open **`https://<your-app>.onrender.com/m`** in **Safari**.
2. Sign in as `mobile`.
3. **Share** → **Add to Home Screen** → **Add**.
4. Open **Dairy Account Pro** from the Home Screen.

### 5. Sharing the link

Send just the address:
```
https://<your-app>.onrender.com/m
```
Anyone who opens it sees a login screen and nothing else — no party, balance or
statement appears without the `mobile` password. Treat that password like the
books: give it only to people who may read every party balance. Revoke access by
deactivating or deleting the `mobile` user.

---

## What the phone can and cannot do

- **Can:** search parties by name / code / phone, open a statement with BS date,
  milk-type and shift filters, see receivable, payable and today's milk/sales.
- **Cannot:** add, edit or delete anything. The `viewer` role is rejected (403) by
  every write route, and there is no mobile write endpoint at all.
- The phone shows **the app's figures as of the last publish**, not live entries
  and not the workbook.

## If something does not work

| Symptom | Cause / fix |
|---|---|
| `http://192.168.100.210:3000/m` does not load | Mac asleep or off Wi-Fi; phone on a different network; or the server is not running (`npm start`) |
| Login says "invalid username or password" | Account not created yet, or the password differs; create it in Settings → User Management as **Viewer**, or re-run the fallback command in §A.2 |
| Phone shows old numbers | Run `node scripts/sync/publish-snapshot.js`; check the banner's "Data as of" date |
| `Snapshot ingest is not configured` | `MOBILE_SYNC_TOKEN` missing in the Render environment |
| `401 Invalid sync token` | The token in `.env` differs from Render's |
| First load very slow | Free Render instance waking up — use the paid instance |
