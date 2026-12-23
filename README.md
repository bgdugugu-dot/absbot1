# Cloud Browser

Chromium runs on your VPS. A web app that you add to the iPhone's Home Screen
shows it live and sends your taps and typing.
Websites see the VPS's IP address.

## 1. Set up the server (Ubuntu or Debian)

```sh
curl -fsSLO https://raw.githubusercontent.com/bgdugugu-dot/absbot1/cloud-browser/setup-vps.sh
sudo bash setup-vps.sh
```

It installs Docker, creates a token, gets an HTTPS certificate and prints the address and token for the app.
Ports 80 and 443 must be free and open.

The address is public and the token is the only lock: whoever has it controls your signed-in accounts. To replace
it, change `ACCESS_TOKEN` in `/opt/cloud-browser/.env` and run `docker compose up -d` there.

## 2. Build the app

Push this folder to a **private** GitHub repository. It builds by itself and puts
`CloudBrowser-unsigned.ipa` in Releases. Sign the IPA with your certificate and install it.

With a Mac: `brew install xcodegen`, then `cd ios && xcodegen generate` and open the project in Xcode.

Change `com.example.cloudbrowser` in `ios/project.yml` if your provisioning profile needs another bundle ID.

## 3. Connect

Open the app and enter the address and the token.

## Use your home IP instead

Run a proxy at home, then enter it in the app under Settings, Proxy. It is saved on the VPS. A proxy changes only the
IP address: sites that also check the browser can still refuse it.

With an Evomi residential proxy (`rp.evomi.com:1000:user:password_country-FR`), the app adds a button: tap it for a new
address, hold it to go back to an earlier one. Evomi can only give an address back while that connection is online.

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
