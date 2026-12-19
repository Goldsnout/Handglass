# Hand glass

Point your phone at a word in a printed poem, tap it, and get its dictionary definition, then its meaning in the poem if you want it.

- Tap a word in the camera view: the frame freezes, the word is highlighted and the answer appears.
- Tap other words on the same frozen page; drag across words to look up a phrase.
- **In context**, **Explain the line** and **Origin** buttons under each definition.
- History of every lookup, and a Review shuffle (**Got it** takes a word out of review, but keeps it in history).
- Settings: answer length, tone, examples on/off.
- Photo button: look up words in a photo from the gallery instead of the live camera.

Text recognition runs on the phone (Tesseract.js). The photo, the page text and the tapped word go to Claude (`claude-sonnet-5-5`), called directly from the phone with your own API key.

## Setup

### 1. Get an API key
1. Sign in at platform.claude.com (a Claude Console account, separate from claude.ai).
2. Add some credit under Billing ($5 lasts a long time: a lookup costs around a cent).
3. Under Settings → Limits, set a low monthly spend limit, since the key is stored on your phone.
4. Create a key under API keys.

### 2. Put the app online (GitHub Pages, free)
The camera only works on an https site, so the app needs a web address.
1. Create a new **public** repository on github.com, for example `hand-glass`.
2. **Add file → Upload files**, then drag in everything from this folder (including the `icons` folder).
3. Go to **Settings → Pages**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
4. After a minute the app is at `https://<your-user-name>.github.io/hand-glass/`.

Nothing private goes in the repository: the API key is only ever typed into the app on the phone.

### 3. Install on the phone
1. Open the address in Chrome on your Android phone and allow the camera.
2. Chrome menu (⋮) → **Add to Home screen** → **Install**.
3. Open Hand glass from the home screen, tap the settings icon (bottom right) and paste your API key.

The first lookup downloads the text-recognition data (a few MB); after that it's cached.

## Updating
Upload the changed files to the repository again. GitHub takes a minute or two to publish them (the repository's **Actions** tab shows a green tick when it's done). The app then picks up the new version the next time it's opened with a connection, and reloads itself once if it was already open.

## Files
- `index.html`, `style.css`: layout and look
- `app.js`: camera, text recognition, tap/drag selection, Claude calls, history, review, settings
- `sw.js`, `manifest.webmanifest`, `icons/`: home-screen install and offline app shell
