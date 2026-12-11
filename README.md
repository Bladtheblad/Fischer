# Fischer

**Play the math, not the cards.**

Fischer is a poker training and bankroll platform built for IT 340 (Intro to Systems Administration) at NJIT. It runs as a full-stack web app deployed across Ubuntu Server virtual machines on a private VLAN.

| Feature | What it does |
| --- | --- |
| **Bankroll Stats Engine** | Logs sessions and reports win rate with a 95% confidence interval, standard deviation, and risk of ruin |
| **Monte Carlo Equity Calculator** | Simulates 10,000+ deals to show how often each hand wins, using a hand evaluator written from scratch |
| **Pascal Preflop Trainer** | Deals a hand and position, scores the user's decision, and tracks accuracy over time |

Fischer is for study and tracking only. It involves no real-money play.

## Project status

| Milestone | Due | Status |
| --- | --- | --- |
| 1. Front end: Home, Login, Register pages hosted on 1 VM | Nov 10, 2026 | ✅ Done |
| 2. Accounts and login across 3 VMs on a VLAN, password hashing, UFW, basic logs | Nov 24, 2026 | ✅ Done |
| 3. Two-step verification (MFA), custom security logs, full poker features | Dec 8, 2026 | ✅ Done: MFA, security logs, Bankroll Stats, Pascal Trainer, Equity Calculator |

## Architecture

```
Browser ──► fischer-frontend 10.10.0.10 ──► fischer-backend 10.10.0.20 ──► fischer-database 10.10.0.30
            nginx: pages + /api proxy         Node.js + Express API            MongoDB 9.0 (auth on)
```

| VM | Role | Software | Firewall (UFW) accepts |
| --- | --- | --- | --- |
| Front end | Serves pages, forwards `/api` to the back end; the only VM reachable from outside | nginx | SSH, HTTP |
| Back end | REST API: register, login, sessions | Node.js, Express, MongoDB driver | API (3000) and SSH from the front end only |
| Database | Stores users and sessions | MongoDB 9.0 | MongoDB (27017) from the back end; SSH from the front end |
| Monitoring | System and custom logs (Milestone 3) | rsyslog | — |

The VMs share a VirtualBox internal network (`fischer-vlan`, 10.10.0.0/24).

## API

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| POST | `/api/auth/register` | Create an account: `firstName`, `lastName`, `username`, `email`, `password` |
| POST | `/api/auth/login` | Log in with `identifier` (username or email) and `password`; sets a session cookie |
| POST | `/api/auth/logout` | End the session |
| GET | `/api/auth/me` | The logged-in user |
| POST | `/api/auth/mfa/setup` | Start turning on two-step verification (returns a secret for the authenticator app) |
| POST | `/api/auth/mfa/enable` | Finish turning it on with a 6-digit `code` |
| POST | `/api/auth/mfa/verify` | Second login step: the 6-digit `code` |
| POST | `/api/auth/mfa/disable` | Turn it off with a current `code` |
| POST | `/api/bankroll/sessions` | Log a poker session: `date`, `gameType`, `stakes`, `location`, `buyIn`, `cashOut`, `hours`, `notes` |
| GET | `/api/bankroll/sessions` | Your sessions, newest first; filters `from`, `to`, `gameType`, `stakes`, `q` (search) |
| DELETE | `/api/bankroll/sessions/:id` | Delete one of your sessions |
| GET | `/api/bankroll/stats` | Win rate, 95% confidence interval, standard deviation, risk of ruin, bankroll check (same filters) |
| PUT | `/api/bankroll/settings` | Set your `startingBankroll` |
| POST | `/api/trainer/deal` | Deal a hand (two cards from the Deck of Cards API) and a position |
| POST | `/api/trainer/answer` | Answer the dealt hand: `handId`, `action` (`raise` or `fold`); scored on the server |
| GET | `/api/trainer/stats` | Trainer accuracy overall and by position, streak, coaching tip |
| GET | `/api/trainer/ranges` | The opening chart for every position |
| POST | `/api/equity` | Equity for 2–6 `hands` (2 cards each) and an optional `board` (0, 3, 4 or 5 cards); `iterations` 1,000–50,000 |

## The math behind Bankroll Stats

Each session has a profit r (cash-out − buy-in) and a length h in hours.

| Stat | Formula | What it tells you |
| --- | --- | --- |
| Win rate | w = Σr ÷ Σh | Average profit per hour |
| Standard deviation | σ = √( Σ(r − w·h)² ÷ h ÷ (n − 1) ) | How big your swings are, per hour |
| 95% confidence interval | w ± 1.96 · σ ÷ √(Σh) | The range your true win rate is in; if it includes $0, you can't yet tell skill from luck |
| Risk of ruin | e^(−2·w·B ÷ σ²) | Chance of ever losing your whole bankroll B (100% if w ≤ 0) |
| Bankroll check | bankroll ÷ (100 big blinds) | Buy-ins for your main cash stakes; aim for 20–30+ |

The formulas live in `backend/src/stats.js` and are tested against hand-worked numbers in `backend/test/stats.test.js`.

## Pascal Preflop Trainer and the Deck of Cards API

The trainer deals two cards and a table position (6-handed: UTG, HJ, CO, BTN, SB) after everyone before you has folded, and asks: **raise or fold?** Answers are scored on the server against a simplified standard opening chart (100 big blinds), which widens from about 17% of hands Under the Gun to 43% on the Button.

- **External API lookup:** cards come from the public [Deck of Cards API](https://deckofcardsapi.com/). The back end shuffles a deck (`/api/deck/new/shuffle/`) and draws two cards at a time (`/api/deck/<id>/draw/?count=2`), reaching the internet through the back-end VM's outbound-only NAT adapter.
- **Fallback:** if the API is slow (3-second timeout) or down, cards are dealt from a local shuffle using Node's secure random numbers, and the outage is written to the security log (at most once every 5 minutes).
- **No peeking:** the correct answer is stored with the dealt hand and only sent to the browser after the user answers. Each hand can be answered once.
- **Progress:** accuracy overall and by position, current streak, last-20 accuracy, and a coaching tip for the weakest position (too loose or too tight).

The ranges live in `backend/src/ranges.js`, written in standard range notation (`55+`, `A2s+`, `KTo+`).

## Monte Carlo Equity Calculator

Pick 2–6 hands and an optional board; Fischer shows each hand's chance of winning (equity), with wins and ties.

- **Hand evaluator** (`backend/src/evaluator.js`, written from scratch): ranks the best 5-card hand out of 5–7 cards by counting ranks and using bitmasks for flushes and straights (including the A-2-3-4-5 "wheel"). Each hand gets a single number, so comparing hands is comparing numbers.
- **Tested three ways:** hand-picked tie-break cases; all **2,598,960** five-card hands, which land exactly on the known category counts (40 straight flushes, 624 four of a kinds, 3,744 full houses, …); and 5,000 random 7-card showdowns cross-checked against a separate brute-force evaluator.
- **Monte Carlo (preflop):** about 1.7 million boards are possible, so it deals 10,000–50,000 random boards and counts wins. The result comes with a 95% margin of error, ±1.96·√(p(1−p)/N).
- **Exact (flop, turn, river):** at most 990 ways to finish the board (45 unseen cards, choose 2), so every one is tried.
- **Checked against known matchups:** AA vs KK ≈ 82% / 18%, QQ vs AKo ≈ 57% / 43%, and A♥K♥ vs 2♣2♦ on Q♥J♥3♠7♣ = exactly 40.91% (18 outs of 44).
- Simulations use CPU, so the endpoint requires a login and is limited to 30 calculations per minute per IP.

## Security

- Passwords hashed with **scrypt** (built into Node.js), with a random salt per password
- **Two-step verification (MFA)** with authenticator-app codes (TOTP, RFC 6238), built on Node's `crypto` module; codes can't be reused, and each login allows 5 wrong codes
- **Custom security log** at `/var/log/fischer/app.log` (JSON lines): sign-ups, logins, failed logins, MFA changes, rate limits, and injection attempts. Passwords never appear in it; failed-login usernames are stored as SHA-256 fingerprints
- Session tokens in **HttpOnly, SameSite=Strict** cookies; only a SHA-256 hash of each token is stored
- Server-side validation; every field must be a plain string, which blocks **NoSQL injection**
- Login and registration **rate-limited** per IP
- MongoDB **authentication on**, with a least-privilege app user; the database listens only on the VLAN
- API runs as an unprivileged `fischer-api` system user under systemd hardening
- **UFW** on every VM allows only the connections each VM needs

## Repository layout

```
fischer/
├── frontend/                 Static site served by nginx
│   ├── index.html, login.html, register.html, dashboard.html, stats.html
│   ├── css/style.css
│   └── js/forms.js, js/dashboard.js, js/stats.js
├── backend/                  Node.js + Express API
│   ├── src/                  server, routes, hashing, sessions, MFA, logging, bankroll, stats math
│   └── test/                 automated tests (npm test)
├── deploy/                   Setup scripts for each VM
│   ├── vm-init.sh            hostname + static VLAN IP
│   ├── logrotate/fischer     weekly rotation of the security log
│   ├── firewall.sh           UFW rules per VM
│   ├── database-setup.sh     MongoDB install + users + authentication
│   ├── backend-deploy.sh     API install as a systemd service
│   ├── frontend-deploy.sh    nginx config + pages
│   ├── status.sh             health check for any VM
│   ├── nginx/fischer.conf
│   └── systemd/fischer-api.service
└── docs/
    ├── milestone-1-setup.md
    ├── milestone-2-setup.md
    └── milestone-3-setup.md
```

## Run the tests

```bash
cd backend
npm install
npm test
```

The tests use an in-memory stand-in for MongoDB, so they run anywhere.

## Deploy

Step-by-step instructions: [docs/milestone-2-setup.md](docs/milestone-2-setup.md) (VMs, VLAN, database), then [docs/milestone-3-setup.md](docs/milestone-3-setup.md) (MFA and security logs).

## AI usage

As required by the course guidelines:

- **Claude (Anthropic)** helped brainstorm the project, draft the proposal, and generate the page mockups.
- **Milestone 1:** Claude generated the initial HTML, CSS, and JavaScript for the Home, Login, and Register pages, plus the nginx config and deploy script.
- **Milestone 2:** Claude generated the back-end API (Express routes, scrypt hashing, sessions, validation, tests), the dashboard page, the front-end API integration, the MongoDB schema and indexes, and the VM setup scripts (VLAN, UFW, MongoDB, systemd).

- **Milestone 3:** Claude generated the two-step verification code (TOTP generator, API routes, login and dashboard screens), the custom security logger, log rotation config, the Bankroll Stats Engine (sessions API, statistics formulas, Stats page and graph), the Pascal Trainer (Deck of Cards API client, opening ranges, trainer API and page), the Equity Calculator (hand evaluator, Monte Carlo and exact equity engine, API and page), and tests.

I reviewed, tested, deployed, and configured everything on my VMs. Later AI-assisted work will be listed here and noted in commit messages.
