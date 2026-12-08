// Which browser a capture runs in. Playwright's own Chromium on Linux cannot decode H.264 or AAC (Chromium leaves the
// patented codecs out; on Windows and macOS it borrows the system's decoder, which is why clips recorded there worked).
// Most stores' videos are H.264 MP4, so on the AWS crawler they never started: zwift.com's hero, which a script starts
// rather than an autoplay attribute, was never nominated for a clip, and the autoplay ones failed as `codec`
// (retake of 8 Dec 2026). Google Chrome has the codecs. The crawler image installs it and sets CRAWLER_BROWSER=chrome
// (ops/crawler/Dockerfile); anywhere else the variable is unset and Playwright's Chromium runs, as before.
//   npm run codec-check says whether this browser plays H.264.

/** Launch options naming the capture browser: `{ channel: 'chrome' }` when CRAWLER_BROWSER says so, else nothing. */
export function captureBrowser(env: NodeJS.ProcessEnv = process.env): { channel?: string } {
  const name = env.CRAWLER_BROWSER?.trim();
  return name && name !== 'chromium' ? { channel: name } : {};
}

/** The capture browser in words, for logs: "chrome" or "Playwright's Chromium". */
export function captureBrowserName(env: NodeJS.ProcessEnv = process.env): string {
  return captureBrowser(env).channel ?? "Playwright's Chromium";
}
