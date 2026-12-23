# Cloud Browser

Chromium runs on your VPS. A web app that you add to the iPhone's Home Screen
shows it live and sends your taps and typing.
Websites see the VPS's IP address.

## Quick setup (Ubuntu or Debian)

```sh
curl -fsSLO https://raw.githubusercontent.com/bgdugugu-dot/absbot1/cloud-browser/setup-vps.sh
sudo bash setup-vps.sh
```

Then open the address it prints in Safari with Tailscale on, tap Share, Add to Home Screen, open the icon and enter
the token. The steps below do the same by hand; the native app in part 2 is optional and has not been compiled yet.

## 1. Start the server

You need a VPS with 2 GB of RAM or more, Docker with the Compose plugin, and Tailscale on both the VPS and the iPhone.

```sh
cp .env.example .env
openssl rand -hex 32      # paste the result after ACCESS_TOKEN= in .env
docker compose up -d --build
docker compose logs       # should say "Listening on 8080"
tailscale serve --bg 8080 # private HTTPS address, only for your Tailscale devices
tailscale serve status    # shows the address to enter in the app
```

If `tailscale serve` asks, turn on HTTPS certificates with the link it prints.
Do not use `tailscale funnel` and do not publish port 8080: whoever gets in controls your signed-in accounts.

To use the AI, set `ANTHROPIC_API_KEY` in `.env`, then run `docker compose up -d` again. It is billed by usage.

## 2. Build the app

Push this folder to a **private** GitHub repository. It builds by itself and puts
`CloudBrowser-unsigned.ipa` in Releases. Sign the IPA with your certificate and install it.

With a Mac: `brew install xcodegen`, then `cd ios && xcodegen generate` and open the project in Xcode.

Change `com.example.cloudbrowser` in `ios/project.yml` if your provisioning profile needs another bundle ID.

## 3. Connect

Turn on Tailscale on the iPhone, open the app, and enter the address and the token.

## Use your home IP instead

Run a SOCKS5 proxy on a computer at home that listens only on its Tailscale address, then set
`BROWSER_PROXY=socks5://100.x.y.z:1080` in `.env`. Avoid switching the whole VPS to a Tailscale exit node:
that can cut your SSH connection.

## If Chromium does not start

"No usable sandbox" means the VPS blocks user namespaces, which Ubuntu 23.10 and later can do. Prefer
allowing them on the host (`sysctl kernel.apparmor_restrict_unprivileged_userns=0`). `CHROMIUM_SANDBOX=0` in
`.env` also works, but leaves only Docker between a hostile page and your VPS.

## Limits

- No sound, downloads, file uploads or pinch to zoom. Dropdown menus may not appear in the picture: use the
  keyboard's keys or ask the AI to choose.
- Cloudflare Turnstile and similar checks may refuse a VPS address, even when you tap them yourself.
- Addresses typed by you or the AI cannot point to private networks. A page's own redirects are not checked.

## Test

`cd server && npm ci && npx playwright install chromium && npm test`
