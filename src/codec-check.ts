// Says whether the capture browser (src/capture-browser.ts) plays an H.264 MP4, the format of most stores' videos.
// A browser that cannot never starts them, so their blocks get no clip. No network: ffmpeg makes a three-second test
// video and Playwright serves it from a made-up origin. Needs ffmpeg on the PATH, like clips do.
//   npm run codec-check
// Exits 1 when the capture browser cannot play it. Playwright's own Chromium is tried too, for the record only.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { captureBrowser, captureBrowserName } from './capture-browser.js';

const ORIGIN = 'https://codec.test';
const DIR = path.resolve('_tmp/codec-check');

type Result = { plays: boolean; said: string; version: string };

function testVideo(): Buffer {
  mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, 'h264.mp4');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-t', '3',
    '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file]);
  return readFileSync(file);
}

async function tryBrowser(options: { channel?: string }, video: Buffer): Promise<Result> {
  const browser = await chromium.launch({ headless: true, ...options });
  try {
    const page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/h264.mp4') return route.fulfill({ status: 200, contentType: 'video/mp4', body: video });
      return route.fulfill({ status: 200, contentType: 'text/html',
        body: '<!doctype html><video id="v" muted autoplay playsinline loop src="/h264.mp4" width="320" height="240"></video>' });
    });
    await page.goto(`${ORIGIN}/`);
    const state = await page.evaluate(async () => {
      const v = document.getElementById('v') as HTMLVideoElement;
      const canPlay = v.canPlayType('video/mp4; codecs="avc1.4D401E"');
      const until = Date.now() + 8000;
      while (Date.now() < until && !v.error && !(v.readyState >= 3 && v.currentTime > 0.3)) await new Promise((r) => setTimeout(r, 200));
      return { canPlay, error: v.error?.code ?? null, readyState: v.readyState, time: v.currentTime };
    });
    const plays = !state.error && state.readyState >= 3 && state.time > 0.3;
    const said = plays
      ? `plays (canPlayType "${state.canPlay}", ${state.time.toFixed(1)}s in)`
      : `does not play (canPlayType "${state.canPlay}", error ${state.error ?? 'none'}, readyState ${state.readyState})`;
    return { plays, said, version: browser.version() };
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const video = testVideo();
  const options = captureBrowser();
  const mine = await tryBrowser(options, video);
  console.log(`${mine.plays ? 'PASS' : 'FAIL'}  H.264 in the capture browser, ${captureBrowserName()} ${mine.version}: ${mine.said}`);
  if (options.channel) {
    const bundled = await tryBrowser({}, video).catch((e) => ({ plays: false, said: `did not start: ${(e as Error).message.split('\n')[0]}`, version: '?' }));
    console.log(`info  H.264 in Playwright's Chromium ${bundled.version}: ${bundled.said}`);
  }
  if (!mine.plays) {
    console.log('Videos in this format will not start, so their blocks get no clip. Set CRAWLER_BROWSER=chrome with Google Chrome installed (npx playwright install chrome).');
    process.exit(1);
  }
  console.log('H.264 plays');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
