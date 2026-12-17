# Deploying Oporichito (for about 1,000 to 2,000 people at once)

## What it can handle
Load test on one machine (server and 2,000 fake users together, Node 22): 2,000 connected users chatting, 0 errors, about 20,800 messages delivered with none lost, 99th percentile delay 14 ms.
Real phones on mobile networks add their own delay, but the server is not the limit at this size.
Rerun the test on your own server before launch: `npm run load -- 2000 60`

## Server to rent
- 2 vCPU, 2 to 4 GB RAM, Ubuntu 24.04. Expect roughly USD 12 to 25 per month in Singapore (DigitalOcean 1 vCPU/2 GB is about $12, 2 vCPU/4 GB about $24; OVHcloud is cheaper). Prices change often, so check the provider's page before paying.
- Choose Singapore (or Bangalore if the provider has it): closest to Bangladesh. Avoid Europe and the US, they add 150 ms or more.
- Check that your card works for international payments before you pick a provider.
- Run ONE app process. The waiting queue is in memory, so more processes would split users into separate groups.

## Steps
1. Point your domain to Cloudflare and add an A record to the server's IP (proxy on).
2. Server setup:
       sudo apt update && sudo apt install -y nginx ufw
       curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
       sudo npm i -g pm2
3. Upload the project, then:
       cd oporichito && npm ci --omit=dev
       cp .env.example .env && nano .env        # set HASH_SALT (openssl rand -hex 32), ALLOWED_ORIGINS, ADMIN_TOKEN
       pm2 start ecosystem.config.js && pm2 save && pm2 startup
4. Allow many open connections. Run `sudo systemctl edit pm2-$USER`, add the two lines below, then `sudo systemctl daemon-reload && sudo systemctl restart pm2-$USER`:
       [Service]
       LimitNOFILE=65535
5. Copy `deploy/nginx.conf` to `/etc/nginx/sites-available/oporichito`, edit the domain and certificate paths, enable it, `sudo nginx -t && sudo systemctl reload nginx`. Raise nginx limits as the comment at the top says.
6. Cloudflare dashboard: SSL/TLS mode Full (strict), Always Use HTTPS on, WebSockets on (default), Bot Fight Mode on. Add a rate-limit rule for `/socket.io/`.
7. Firewall: `sudo ufw allow 22 && sudo ufw allow from <each Cloudflare IP range> to any port 443 && sudo ufw enable`. The ranges are listed at cloudflare.com/ips. This stops people reaching your server directly and faking the country or IP headers.
8. Monitoring: add `https://yourdomain.com/healthz` to UptimeRobot (free). Check load any time with
       curl -H "x-admin-token: YOURTOKEN" http://127.0.0.1:3000/admin/stats

Docker instead of PM2: `docker compose up -d --build` (uses `docker-compose.yml`, keeps `data/` on disk).

## Moderation (do this before and after launch)
- Fill in `data/badwords.txt` with Bangla and Banglish words. Restart to load.
- Read `data/reports.jsonl` daily. Each line has the reason, the last messages and anonymous ids.
- Unban a mistake: `curl -X POST -H "x-admin-token: TOKEN" http://127.0.0.1:3000/admin/unban/<id from the report>`
- Bans escalate: 30 minutes, 24 hours, then 7 days. They apply to the browser id, not the IP, because many mobile users share one IP.
- Delete old reports on the schedule you promise in the Privacy Policy.
- Back up the `data/` folder.

## Before you go public
- [ ] Replace every REPLACE-WITH-... in `public/privacy.html` and `public/terms.html`.
- [ ] Have a lawyer in Bangladesh review the Terms, Privacy Policy, and your duties for user content and law-enforcement requests. This guide is not legal advice.
- [ ] Decide who answers reports and the contact email, and check it daily.
- [ ] Test on 2 or 3 real phones (Android and iPhone) on Grameenphone/Robi/Banglalink data.
- [ ] Run `npm test` and the load test on the final server.

## Known limits
- A bad user can clear browser storage to get a new id. Cloudflare Bot Fight Mode and the connection limits slow this down; they do not stop it.
- Word filters miss spelling tricks. Human review of reports matters more.
- Restarting the server disconnects everyone for a few seconds. Users press "New chat".
- Above roughly 8,000 to 10,000 users at once you need several servers, the Socket.IO Redis adapter and a shared queue in Redis.
