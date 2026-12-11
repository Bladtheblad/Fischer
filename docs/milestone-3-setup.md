# Milestone 3 setup guide

Milestone 3 requires (from the project spec):

- [x] Hosted in at least 3 VMs on a VLAN (FE, BE, DB) — done in Milestone 2
- [ ] **Multi-Factor Authentication** or Email Verification → **Part A** (this guide)
- [ ] **Logging and password hashing within logs** → **Part A** (this guide)
- [ ] **System AND custom logs** → **Part A** (this guide)
- [ ] Complete website and all specific deliverables → Part B (poker features)
- [ ] Trello + GitHub updated

Part A takes about **30 minutes** to deploy.

---

## What Part A adds

### Two-step verification (MFA)

Users can turn on **two-step verification** from the dashboard. After that, logging in takes the password **and** a 6-digit code from an authenticator app on their phone (Google Authenticator, Microsoft Authenticator, Authy).

- The codes are **TOTP** (time-based one-time passwords, RFC 6238), computed with Node's built-in `crypto` module. No extra library was needed.
- The server and the phone share a secret key. Every 30 seconds, both compute `HMAC-SHA1(secret, time step)` and turn it into a 6-digit number.
- A correct password with MFA on gives a **5-minute challenge cookie**, not a session. Only a correct code turns it into a real login.
- Each challenge allows **5 wrong codes**, then the user has to log in again.
- A code **can't be reused** once accepted.

### Custom security log

The back end writes every security event as one JSON line to **`/var/log/fischer/app.log`**:

| Event | When |
| --- | --- |
| `user.registered` | Account created; records that the password was stored as a salted **scrypt** hash |
| `auth.login.succeeded` | Login worked (`mfa: true` if a code was used) |
| `auth.login.failed` | Wrong password or unknown user; the username is stored only as a **SHA-256 fingerprint** |
| `auth.login.mfa_required` | Password right, waiting for the 6-digit code |
| `auth.mfa.enabled` / `disabled` | Two-step verification turned on or off |
| `auth.mfa.verified` / `failed` / `locked_out` | Code accepted, wrong, or too many wrong codes |
| `auth.logout` | Logged out |
| `security.injection_attempt` | Someone sent `{"$gt": ""}`-style input (NoSQL injection) |
| `security.rate_limited` | Too many attempts from one IP |

**"Password hashing within logs":** passwords never appear in any log. When an event involves credentials, the log only contains hashes: failed-login usernames become a SHA-256 fingerprint (people sometimes type their password into the username box), and sign-ups record the hashing method (`scrypt`, N=16384, salted), never the password or its hash. An automated test checks that the typed password appears in no log entry.

The log rotates weekly (`/etc/logrotate.d/fischer`) and keeps 8 weeks, compressed.

---

## Part 1 — Put the new code on GitHub (laptop, 10 minutes)

The code comes as **four zips**, one per commit, so your GitHub history shows each step separately. For **each zip, in order**:

1. Extract it in Downloads (right-click → **Extract All**).
2. Copy it over your project (change the folder name to match the zip):
   ```
   robocopy "%USERPROFILE%\Downloads\fischer-m3-1-mfa-api\fischer" "%USERPROFILE%\Downloads\fischer-milestone-1\fischer" /E
   ```
3. Commit it with that zip's message:
   ```
   cd %USERPROFILE%\Downloads\fischer-milestone-1\fischer
   git add -A
   git commit -m "THE MESSAGE FOR THIS ZIP"
   ```

| Order | Zip | Commit message |
| --- | --- | --- |
| 1 | `fischer-m3-1-mfa-api.zip` | `Add two-step verification (TOTP) to the API` |
| 2 | `fischer-m3-2-mfa-screens.zip` | `Add two-step verification screens to login and dashboard` |
| 3 | `fischer-m3-3-security-log.zip` | `Add custom security log with hashed identifiers` |
| 4 | `fischer-m3-4-docs.zip` | `Add Milestone 3 setup guide and update README` |

After all four:
```
git push
```

---

## Part 2 — Update the back end (10 minutes)

Start the VMs in order: **Fischer-frontend**, then **Fisher-Database**, then **Fischer-backend**. Then from Windows Command Prompt:
```
ssh -p 2222 bladimir@localhost
ssh bladimir@10.10.0.20
```

On the back end:
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/backend-deploy.sh
```
It doesn't ask for the database line this time; it reuses the saved one. It should end with:
```
Fischer API is running:  {"ok":true,"service":"fischer-api"}
Security log:            /var/log/fischer/app.log
```

**Check the clock.** MFA codes only work if the back end's clock is right (within 30 seconds):
```
timedatectl
```
Look for **`System clock synchronized: yes`**. If it says `no`:
```
sudo systemctl restart systemd-timesyncd
```
Wait 30 seconds and check again.

Then go back to the front end:
```
exit
```

---

## Part 3 — Update the front end (2 minutes)

On the front end:
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/frontend-deploy.sh
```

---

## Part 4 — Try it (5 minutes)

1. Open **http://localhost:8080** and log in.
2. On the dashboard, scroll to **Two-step verification** → **Turn on**.
3. On your phone, open **Google Authenticator** (or Microsoft Authenticator) → **+** → **Enter a setup key**:
   - Account name: `Fischer`
   - Key: the code shown on the page (spaces don't matter)
   - Type: **Time based**
4. Type the 6-digit code from the app → **Turn on**. The badge changes to **On**.
5. **Log out**, then log in again. After your password, you're asked for the code. Enter the current one from the app.

---

## Part 5 — Show the logs (for your demo)

**Custom security log** (back end):
```
sudo tail -n 20 /var/log/fischer/app.log
```
Watch it live while you log in from the browser:
```
sudo tail -f /var/log/fischer/app.log
```
Press **Ctrl + C** to stop.

**Prove no password is in the log** (replace with the password you used):
```
sudo grep -c 'YOUR-PASSWORD' /var/log/fischer/app.log
```
→ `0`

**System logs** (from Milestone 2, still required):

| Log | VM | Command |
| --- | --- | --- |
| Website requests | Front end | `sudo tail -n 20 /var/log/nginx/fischer_access.log` |
| API requests | Back end | `sudo journalctl -u fischer-api -n 20` |
| Database | Database | `sudo tail -n 20 /var/log/mongodb/mongod.log` |
| Firewall blocks | Any | `sudo journalctl -k --grep UFW -n 20` |
| SSH logins | Any | `sudo journalctl -u ssh -n 20` |

**System vs. custom:** system logs are written by the operating system and services (nginx, systemd, MongoDB, UFW) on their own. The custom log is written by Fischer's own code and records what *users* did (sign-ups, logins, failed attempts, MFA changes, attacks).

**One screen with everything:** `sudo bash ~/fischer/deploy/status.sh` on the back end shows the API, the database connection, and the last 3 security events.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "That code didn't match" every time | The back end's clock is off. Run `timedatectl` on the back end (see Part 2). Also make sure your phone's time is set automatically. |
| Lost your phone / can't log in with MFA on | On the database VM, turn it off for that account: `mongosh "<MONGO_URI from /root/fischer-db-credentials.txt>"` then `db.users.updateOne({ username: "NAME" }, { $set: { mfaEnabled: false, mfaSecret: null } })` |
| `/var/log/fischer/app.log` doesn't exist | It's created the first time something is logged. Log in once, then check again. If it still doesn't exist, run `sudo journalctl -u fischer-api -n 20` and look for "Audit log ... is not writable". |
| `backend-deploy.sh` fails at `npm ci` | The back end needs internet (Adapter 1, NAT) to download packages. |
| Login page shows the old version | Press **Ctrl + F5** to reload without the browser cache. |

---

# Part B1 — Bankroll Stats Engine

## What it adds

A **Stats** page (`stats.html`, linked from the dashboard and the menu) where users:

- **Log sessions:** date, cash game or tournament, stakes, location, buy-in, cash-out, hours, notes
- **Search and filter** their history by date range, game type, or text (location, stakes, notes)
- See their **win rate with a 95% confidence interval**, **standard deviation**, and **risk of ruin**
- Set a **starting bankroll** and get a **bankroll check** for the stakes they play most
- See a **graph** of their running total, with each session's result as a bar (hover for details)
- See results **by stakes**, and **delete** a session (two clicks, so it can't happen by accident)

Sessions are stored in a new MongoDB collection, `pokerSessions`, created automatically. Users can only ever see or delete their own sessions.

## Commits (laptop)

Same as Part A: extract each zip, `robocopy` it over your project, then commit with its message, **in order**:

| Order | Zip | Commit message |
| --- | --- | --- |
| 5 | `fischer-m3-5-sessions-api.zip` | `Add bankroll sessions API (log, list, search, delete)` |
| 6 | `fischer-m3-6-stats-engine.zip` | `Add stats engine: win rate CI, std dev, risk of ruin` |
| 7 | `fischer-m3-7-stats-page.zip` | `Add Bankroll Stats page with bankroll graph` |
| 8 | `fischer-m3-8-docs.zip` | `Document Bankroll Stats in README and setup guide` |

Then `git push`.

## Deploy (VMs)

On the **back end** (`ssh -p 2222 bladimir@localhost`, then `ssh bladimir@10.10.0.20`):
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/backend-deploy.sh
exit
```

On the **front end**:
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/frontend-deploy.sh
```

## Try it

1. Open **http://localhost:8080**, press **Ctrl + F5**, and log in.
2. On the dashboard, click **Open Bankroll Stats**.
3. Under **Your bankroll**, enter a starting bankroll (for example `1000`) → **Save bankroll**.
4. **Log a few sessions.** With 2 or more, the confidence interval, standard deviation, and risk of ruin appear.
5. Hover over the graph to see each session's result and running total.

## Explaining it

- **Why a confidence interval?** A few lucky nights can make a losing player look like a winner. The interval shows the range the true win rate is in. If it includes $0/hr, the page says the sample is still too small.
- **Why divide by hours in the standard deviation?** Sessions have different lengths. Treating each hour as an independent result means a session of h hours has variance σ²·h, so each squared miss is divided by h.
- **Risk of ruin** is the standard result for a random walk with drift w and variance σ² per hour: the chance of ever hitting $0 from bankroll B is e^(−2wB/σ²).
- **Security:** every field is validated on the server; amounts must be numbers or numeric text (so `{"$gt": 0}` is rejected and logged as an injection attempt); text search is escaped before it reaches MongoDB's `$regex`; every query includes the logged-in user's ID.

---

# Part B2 — Pascal Preflop Trainer

## What it adds

A **Pascal Trainer** page (`trainer.html`, linked from the dashboard and the menu):

- The server deals two cards and a seat. Everyone before you has folded: **Raise** or **Fold**? (Keys: **R**, **F**, then **N** for the next hand.)
- Instant feedback: **Correct** or **Not quite**, why, and the full **opening chart** for that seat with your hand outlined.
- Progress: accuracy, hands played, streak, last 20 hands, **accuracy by position**, and a **coaching tip** ("You fold too many hands on the Button").

**API lookup requirement:** the cards come from the public **Deck of Cards API** (deckofcardsapi.com). The back end calls it over the internet through its NAT adapter. If the API can't be reached, the trainer deals from a local shuffle instead, the page says so, and a `trainer.deck_api_unavailable` warning goes into the security log.

Answered hands are stored in a new MongoDB collection, `trainerHands`, created automatically.

## Commits (laptop)

Same as before: extract each zip, `robocopy` it over your project, then commit with its message, **in order**:

| Order | Zip | Commit message |
| --- | --- | --- |
| 9 | `fischer-m3-9-deck-api.zip` | `Add Deck of Cards API client with local fallback` |
| 10 | `fischer-m3-10-trainer-api.zip` | `Add preflop ranges and trainer API with server-side scoring` |
| 11 | `fischer-m3-11-trainer-page.zip` | `Add Pascal Trainer page with range chart and progress` |
| 12 | `fischer-m3-12-docs.zip` | `Document the Pascal Trainer and Deck of Cards API` |

Then `git push`.

## Deploy (VMs)

On the **back end** (`ssh -p 2222 bladimir@localhost`, then `ssh bladimir@10.10.0.20`):
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/backend-deploy.sh
```

Check that the back end can reach the Deck of Cards API:
```
curl -s "https://deckofcardsapi.com/api/deck/new/shuffle/?deck_count=1"
```
You should see `"success": true` and a `deck_id`. Then:
```
exit
```

On the **front end**:
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/frontend-deploy.sh
```

## Try it

1. Open **http://localhost:8080**, press **Ctrl + F5**, and log in.
2. On the dashboard, click **Open Pascal Trainer**.
3. Under the cards it should say **"Cards dealt by the Deck of Cards API (deckofcardsapi.com)"**. If it says "dealt locally," the back end can't reach the internet: check that its Adapter 1 (NAT) is connected, then run the `curl` command above.
4. Play 10–20 hands. Watch **Accuracy by position** fill in, and the coaching tip appear.

## Explaining it

- **Why positions matter:** the later you act, the fewer players are left who could have a better hand, so you can raise more hands. The chart opens about 17% of hands Under the Gun and 43% on the Button.
- **Why score on the server?** If the browser knew the answer, anyone could read it in the developer tools. The answer is stored with the dealt hand in MongoDB and only revealed after you answer, and each hand can be answered once.
- **Why a fallback?** External APIs go down. A secure local shuffle keeps the trainer working, and the outage is logged so an admin can see it.
- **Firewall:** the back end's UFW allows all outgoing traffic, so it can call the API; incoming connections are still only accepted from the front end.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Page says "dealt locally" | On the back end, run the `curl` command above. If it fails, the back end has no internet: in VirtualBox, check **fischer-backend → Settings → Network → Adapter 1** is **NAT** and **Cable Connected**. |
| See API outages in the log | On the back end: `sudo grep deck_api_unavailable /var/log/fischer/app.log` |
| "That hand is no longer open" | You dealt a new hand in another tab. Click **Next hand**. |

---

# Part B3 — Monte Carlo Equity Calculator

## What it adds

An **Equity Calculator** page (`equity.html`, linked from the dashboard and the menu):

- Pick 2–6 players' cards and an optional board (flop, turn, river) from a 52-card picker.
- **Calculate** shows each hand's equity (chance to win), wins, ties, and the made hand.
- **Before the flop:** a Monte Carlo simulation of 10,000–50,000 random boards, with a ± margin of error.
- **On the flop, turn or river:** an exact answer, trying every possible way to finish the board.
- **Try** buttons load example matchups for your demo (AA vs KK, coin flip, flush draw vs set, 18 outs on the turn, 3-way all-in).

No database changes and no new packages: the evaluator and simulation are plain JavaScript in `backend/src/evaluator.js` and `backend/src/equity.js`.

## Commits (laptop)

Same as before: extract each zip, `robocopy` it over your project, then commit with its message, **in order**:

| Order | Zip | Commit message |
| --- | --- | --- |
| 13 | `fischer-m3-13-hand-evaluator.zip` | `Add poker hand evaluator for 5 to 7 card hands` |
| 14 | `fischer-m3-14-equity-engine.zip` | `Add Monte Carlo and exact equity engine with API` |
| 15 | `fischer-m3-15-equity-page.zip` | `Add Equity Calculator page with card picker` |
| 16 | `fischer-m3-16-docs.zip` | `Document the Equity Calculator` |

Then `git push`.

## Deploy (VMs)

On the **back end** (`ssh -p 2222 bladimir@localhost`, then `ssh bladimir@10.10.0.20`):
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/backend-deploy.sh
exit
```

On the **front end**:
```
cd ~/fischer && git fetch && git reset --hard origin/main
sudo bash deploy/frontend-deploy.sh
```

## Try it

1. Open **http://localhost:8080**, press **Ctrl + F5**, and log in.
2. On the dashboard, click **Open Equity Calculator**.
3. Click **AA vs KK**: about **82% vs 18%**, labeled Monte Carlo with a ± margin.
4. Click **18 outs on the turn**: exactly **40.91% vs 59.09%**, labeled Exact (44 river cards).

## Explaining it

- **What's equity?** Your share of the pot if the hand were played out many times: wins, plus a fair share of ties.
- **Why Monte Carlo?** Before the flop there are about 1.7 million boards for 2 players. A random sample of 10,000 gets within about ±1 percentage point, in a fraction of the time. More simulations shrink the margin: it falls with the square root of N, so 4× the simulations halves the error.
- **Why exact after the flop?** Only 990 turn-and-river combinations are left for two players (45 unseen cards, choose 2), so trying all of them is instant and has no error at all.
- **How do you know the evaluator is right?** It's tested against all 2,598,960 five-card hands (exact known category counts) and 5,000 random 7-card showdowns compared with a separate brute-force evaluator.
- **Security:** card input is validated (real cards only, no duplicates, 2 cards per player, 0/3/4/5 board cards); the simulation size is capped at 50,000; and the endpoint needs a login and is rate-limited to 30 calculations per minute, so nobody can tie up the back end's CPU.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Too many calculations" | The rate limit: wait a minute. |
| "Player 1 needs 2 cards" or a board message | Fill in both cards for every player; the board needs 0, 3, 4 or 5 cards. |
| Page shows the old dashboard without the Equity button | Press **Ctrl + F5**. |
