# Deploying for free

Pick by how many people you expect. Details checked in December 2026; free plans change, so confirm on each provider's page.

| Path | Real capacity | Catch |
|---|---|---|
| A. Your own PC + Cloudflare Tunnel | a few hundred (depends on your PC and internet) | PC must stay on |
| B. Render free plan | small demo, tens to low hundreds (about 512 MB RAM, a fraction of a CPU) | sleeps after 15 min without traffic, about 1 min to wake, files are lost on restart |
| C. Oracle Cloud Always Free (Arm VM, up to 4 CPU / 24 GB) | enough for 2,000 users | needs a card Oracle accepts; free VMs are sometimes out of stock |

## A. Your own PC + Cloudflare Tunnel (fastest, for friends and testing)
1. Install Node 20+ and `cloudflared` (cloudflare.com, Downloads).
2. In the project folder create `.env` with one line: `TRUST_CLOUDFLARE=true`
   (without it every visitor looks like one IP and gets blocked after 30 connections).
3. `npm install` then `npm start`.
4. In a second terminal: `cloudflared tunnel --url http://localhost:3000`
5. It prints a link like `https://random-words.trycloudflare.com`. Share it. The link changes each time. Quick tunnels are for testing only.
6. Later, with a domain on Cloudflare, you can make a permanent named tunnel.

## B. Render free plan
1. Put the project on GitHub (the `.gitignore` already skips `.env` and `node_modules`).
2. On render.com: New, then Blueprint, pick your repo. It reads `render.yaml`.
3. You get `https://oporichito.onrender.com`. HTTPS works out of the box.
4. Things to know:
   - The server sleeps after 15 minutes with no traffic. The first visitor waits about a minute.
   - Bans and reports in `data/` are lost on every restart. Treat bans as temporary.
   - No Cloudflare means no Bangladesh-only block (`BD_ONLY` needs Cloudflare).
   - Free hours are limited per month. Render suspends free services if they run out.

## C. Oracle Cloud Always Free (best free option for real traffic)
1. Sign up at oracle.com/cloud/free. You need a phone number and a credit card. Oracle says it does not accept debit cards that need a PIN, or virtual, single-use or prepaid cards. Many Bangladeshi cards may fail: ask your bank about an international credit card first.
2. Choose your home region carefully. Free VMs can only be created in it. Pick Singapore if it is offered, because it is closest to Bangladesh.
3. Create an Ampere A1 instance (Ubuntu 24.04, for example 2 CPU and 12 GB). If you see "out of host capacity", try again later or in another availability domain.
4. Stay inside the Always Free limits (4 CPU and 24 GB in total) or Oracle can disable and delete the instances.
5. Open ports 80 and 443 in the Oracle network security list and in the server firewall (Oracle Ubuntu images block them by default).
6. Follow `docs/DEPLOY.md` from the "Steps" section. Node and nginx run fine on Arm.
7. Read Oracle's Always Free page about idle instances: they list low-usage conditions under which unused free instances can be reclaimed.

## Moving to a paid server later
Nothing in the code changes. Copy the project and `data/` folder, and follow `docs/DEPLOY.md`.

## Free means no custom domain at first
Free links (`trycloudflare.com`, `onrender.com`) work but look less trustworthy. A `.com` costs about USD 10 to 15 a year when you are ready.
