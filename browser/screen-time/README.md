# Meerkat Screen Time for Chrome and Edge

Website tracking is optional and local to this PC. App screen time works without the extension. Install only the extension bundled with a trusted copy of Meerkat. Without a verified site, browser time is omitted. Enable the extension in only one profile per browser. Profiles can share a browser process, so a second profile’s initial handshake could interrupt an active site in the first.

## Enable for one profile

1. In Meerkat, select **Screen Time** in the sidebar or press Alt+2. Choose **Start recording apps**, then **Data & privacy → Enable websites** and confirm. Keep the desktop app running.
2. In the browser profile you want to use, open `chrome://extensions` or `edge://extensions`. If developer mode is permitted, turn it on, choose **Load unpacked**, and select **browser/screen-time/extension** from Meerkat. Use **Open extension folder** in Screen Time to locate it. This is the folder containing `manifest.json`. See the official instructions for [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) and [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading).
3. Open **Meerkat Screen Time** in the browser’s Extensions menu. Choose **Enable in this browser** and review the optional tabs permission. A browser warning may mention browsing history. This extension uses [tab metadata](https://developer.chrome.com/docs/extensions/reference/api/tabs#permissions) to identify the focused site. It has no history or page access permission.
4. Check for **Connected to Meerkat on this PC**. If the desktop app was closed or tracking was paused, check the settings in Meerkat and choose **Reconnect** in the popup. When you return to the browser within 15 seconds of a failed connection, the extension retries once at the end of that wait if the window still has focus and permission is still granted. **Reconnect** skips the wait.

Choose **Stop sharing** to revoke the [optional permission](https://developer.chrome.com/docs/extensions/reference/api/permissions) for that profile and close its local connection. You can also remove the extension in the browser. Turning off website tracking in Meerkat applies across profiles. Previously recorded totals are managed separately in Meerkat.

## What reaches Meerkat

- The worker sends a blank first message and waits for approval from the running app before querying the active tab. It checks a focused, normal, non-private window and a single active, fully loaded HTTP(S) tab. Unknown, discarded, frozen and navigating tabs do not contribute a site. The [manifest](https://developer.chrome.com/docs/extensions/reference/manifest/incognito) excludes Incognito and InPrivate.
- The browser supplies a URL as tab metadata. The worker extracts only the lowercase hostname, including subdomains, with international names in ASCII. For example, `https://news.example.org:8443/article?q=x` contributes `news.example.org`. Hostnames can themselves be sensitive. IP addresses, localhost, .local and single-label names are excluded.
- The extension neither saves nor sends full URLs, page titles, credentials, paths, query strings or fragments. It has no content scripts, extension storage, remote code or network requests. A [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) or [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) native messaging port connects to `com.tzz.meerkat.screen_time` on this PC.
- Each frame contains only `host` (a hostname or `null`) and `atMs` (a millisecond timestamp). The local host replies with `{"ok":true,"active":true}` for an eligible foreground browser. A connected but ineligible session receives `{"ok":true,"active":false}` and sends only blank heartbeats until eligibility returns. The bridge and desktop also discard any hostname arriving after a change in eligibility. The two-second heartbeat refreshes the sample. Tab changes invalidate pending reads and send a clear. While the browser is unfocused, the same connection sends only blank heartbeats without querying tabs. Permission removal, stale acknowledgements, suspension or rejection end the connection. No site is queued for later delivery.

## Verification

From the repository root run `node --test browser/screen-time/tests.mjs`. The tests simulate browser APIs and native messaging, without opening a browser, registering a native host or accessing real tabs.

The [public manifest key](https://developer.chrome.com/docs/extensions/reference/manifest/key) fixes the unpacked extension ID at `feodamkapiidlbghgaklofmmpjdkpkca`. It does not authenticate the contents of an unpacked directory. Keep that directory trusted. Changes to the key require a corresponding change to the native host’s exact allowed origin and tests.
