# Snowball Battle: WebRTC test

Same 2D game, but phones connect straight to the TV page. There is no server to run.

## Put it online (GitHub Pages)
1. Create a public repository, choose **uploading an existing file**, and drop in every file from this folder.
2. **Settings > Pages**: deploy from branch `main`, folder `/ (root)`. Wait a minute or two.
3. Open `https://YOURNAME.github.io/REPO/` on the laptop connected to the TV.
4. Scan the QR code with the phones.

Any static `https://` host works the same way.

## What to check
- Do the phones that failed before connect now?
- The lobby on each phone shows how it connected:
  - **directly**: phone and laptop talk to each other
  - **through a relay**: this network blocked the direct way, so PeerJS's shared relay is helping
- Lock a phone for 10 seconds and unlock it. It should come back as the same player.

## Files
- `index.html`: the TV. `play.html`: the phone.
- `net.js`: all connection code, including the jobs `server.js` used to do.
- `config.js`: change this only to use your own introduction service.
- `peerjs.min.js` (1.5.5) and `qrcode.js` (2.0.4): libraries, both MIT licensed.
