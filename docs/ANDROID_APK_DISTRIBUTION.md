# Android APK Distribution (Post-Web-Install Route)

ZENWAY is distributed first as an installable Progressive Web App (`manifest.webmanifest` + `/sw.js`) for Android, desktop, and iPhone Safari (Add to Home Screen).

When an optional signed Android wrapper (Trusted Web Activity / Capacitor) is needed later:

1. **Build & Sign:**
   - Generate a signed release `.apk` (or `.aab` + signed `.apk`) pointing to `https://zenway.runs-on.dev` with verified Digital Asset Links (`/.well-known/assetlinks.json`) so `upi://pay` intents and OAuth/deep-link callbacks return cleanly to the app.
2. **Host via GitHub Releases:**
   - Publish the signed `.apk` as a versioned **GitHub Releases** asset on `HonneshGuptha/ZENWAY` (with SHA-256 checksum).
3. **Link from Website:**
   - Add a clearly labeled **Android APK (Direct Download)** link on `/help` pointing to the GitHub Releases asset, keeping the browser PWA install as the primary cross-platform option.

*Note: No APK binary is built or published in this batch.*
