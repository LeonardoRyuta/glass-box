import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const FFMPEG = new URL("../node_modules/@remotion/compositor-win32-x64-msvc/ffmpeg.exe", import.meta.url).pathname.replace(/^/([A-Z]:)/, "$1");
export const CLIPS = new URL("../public/clips", import.meta.url).pathname.replace(/^/([A-Z]:)/, "$1");
export const SITE = "https://leonardoryuta.github.io/glass-box/";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A visible cursor, since headless Chrome draws none. It follows real mouse events and dips on click.
const CURSOR = `
(() => {
  const add = () => {
    if (document.getElementById("__cursor")) return;
    const c = document.createElement("div");
    c.id = "__cursor";
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 9-6.5 1.4L9.6 19z" fill="#1b1b1b" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: "fixed", left: "-50px", top: "-50px", zIndex: 2147483647, pointerEvents: "none", transition: "transform .12s ease-out" });
    document.documentElement.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.left = e.clientX - 4 + "px"; c.style.top = e.clientY - 2 + "px"; }, true);
    addEventListener("mousedown", () => { c.style.transform = "scale(.82)"; }, true);
    addEventListener("mouseup", () => { c.style.transform = "scale(1)"; }, true);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", add); else add();
})();`;

export async function open() {
  const browser = await puppeteer.launch({
    executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true,
    args: ["--hide-scrollbars", "--force-color-profile=srgb"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 810, deviceScaleFactor: 4 / 3 });
  await page.evaluateOnNewDocument(CURSOR);
  page.on("pageerror", (e) => console.error("pageerror", e.message));
  return { browser, page };
}

/**
 * Record the page via the DevTools screencast: keep every frame with its timestamp, then encode to
 * constant-frame-rate H.264 with each frame shown for exactly as long as it was on screen.
 */
export async function record(page, name, fn) {
  const dir = `${CLIPS}/_frames_${name}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const client = await page.createCDPSession();
  const frames = [];
  client.on("Page.screencastFrame", (e) => {
    const f = `${dir}/${String(frames.length).padStart(6, "0")}.jpg`;
    writeFileSync(f, Buffer.from(e.data, "base64"));
    frames.push({ f, t: e.metadata.timestamp });
    client.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {});
  });
  await client.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  const wallStart = Date.now();
  try {
    await fn();
  } finally {
    const wallEnd = Date.now();
    await client.send("Page.stopScreencast");
    await client.detach();
    if (!frames.length) throw new Error("no frames captured");
    // Frame timestamps are in seconds. The last frame lasts until the recording stopped.
    const lastEnd = frames[0].t + (wallEnd - wallStart) / 1000;
    const lines = ["ffconcat version 1.0"];
    frames.forEach((fr, i) => {
      const next = i + 1 < frames.length ? frames[i + 1].t : Math.max(lastEnd, fr.t + 0.04);
      lines.push(`file '${fr.f}'`, `duration ${Math.max(0.001, next - fr.t).toFixed(4)}`);
    });
    lines.push(`file '${frames[frames.length - 1].f}'`);
    writeFileSync(`${dir}/list.txt`, lines.join("\n"));
    execFileSync(FFMPEG, ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", `${dir}/list.txt`,
      "-vf", "scale=1920:1080:flags=lanczos,format=yuv420p", "-r", "30", "-fps_mode", "cfr", "-c:v", "libx264", "-crf", "16", "-preset", "slow", "-movflags", "+faststart",
      `${CLIPS}/${name}.mp4`]);
    rmSync(dir, { recursive: true, force: true });
    console.log(`recorded ${name}: ${frames.length} frames, ${((wallEnd - wallStart) / 1000).toFixed(1)}s`);
  }
}

/** Move the visible cursor smoothly to an element (or point) and optionally click it. */
export async function moveTo(page, target, { click = false, steps = 28, dx = 0, dy = 0, scroll = true } = {}) {
  let x, y;
  if (typeof target === "string") {
    const el = await page.waitForSelector(target, { visible: true });
    if (scroll) {
      const off = await el.evaluate((n) => n.getBoundingClientRect().top);
      if (off < 90 || off > innerHeightSafe()) {
        await el.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "smooth" }));
        await sleep(900);
      }
    }
    const b = await el.boundingBox();
    x = b.x + Math.min(b.width / 2, 60) + dx;
    y = b.y + b.height / 2 + dy;
  } else ({ x, y } = target);
  await page.mouse.move(x, y, { steps });
  if (click) { await sleep(250); await page.mouse.down(); await sleep(90); await page.mouse.up(); }
}
const innerHeightSafe = () => 700;

/** Smoothly scroll by a distance over a duration (ease in-out). */
export async function scrollBy(page, dy, ms = 1600) {
  await page.evaluate(async (dy, ms) => {
    const y0 = scrollY, t0 = performance.now();
    await new Promise((res) => {
      const f = (t) => {
        const k = Math.min(1, (t - t0) / ms);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        scrollTo({ top: y0 + dy * e, behavior: "instant" });
        k < 1 ? requestAnimationFrame(f) : res();
      };
      requestAnimationFrame(f);
    });
  }, dy, ms);
}

/** Smoothly scroll so an element's top sits `offset` px below the viewport top. */
export async function scrollToEl(page, sel, ms = 1600, offset = 80) {
  const top = await page.$eval(sel, (n, o) => n.getBoundingClientRect().top - o, offset);
  await scrollBy(page, top, ms);
}
