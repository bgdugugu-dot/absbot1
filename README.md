# Cloud Browser

An ordinary Google Chrome runs on your VPS, on a virtual screen. The iPhone app shows that screen live and sends
your touches and typing as mouse and keyboard input, like remote desktop software. Websites see the VPS's IP address,
or the address of the proxy you set in the app.

## 1. Set up or update the server (Ubuntu or Debian, 64-bit PC)

```sh
curl -fsSLO https://raw.githubusercontent.com/bgdugugu-dot/absbot1/cloud-browser/setup-vps.sh
sudo bash setup-vps.sh
```

It installs Docker, creates a token, gets an HTTPS certificate and prints the address and token for the app.
Ports 80 and 443 must be free and open. Run it again to update: the token, sign-ins and proxy are kept.

The address is public and the token is the only lock: whoever has it controls your signed-in accounts. To replace
it, change `ACCESS_TOKEN` in `/opt/cloud-browser/.env` and run `docker compose up -d` there.

## 2. Install the app

Take the newest IPA from Releases, sign it with your certificate and install it. Then enter the address
and token in Settings.

- Tap clicks. Drag scrolls. Hold and drag moves things with the mouse button down. Hold and let go right-clicks.
- The keyboard opens by itself for Chrome's address bar, and with the keyboard button for pages.
- With an Evomi proxy (`rp.evomi.com:1000:user:password_country-FR`), a button gives a new address. Hold it for
  earlier ones or to turn the proxy off. Evomi can only give an address back while that connection is online.

## Video

The screen travels as H.264 video that fits itself to the connection: about 3 Mb/s while things move and nothing while
the page is still. Settings, Connection shows the delay, pictures per second, data use and the VPS's load.

## Limits

- No sound, and files stay on the VPS.
- Websites can still refuse the VPS or proxy address, or ask for a check.

## Test

`cd server && npm ci && npm test` needs Google Chrome, Xvnc, openbox, xdotool, xclip, xrandr and ffmpeg.
GitHub runs the same tests in the Docker image.
