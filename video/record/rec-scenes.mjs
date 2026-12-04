import { fileURLToPath } from "node:url";
import { open, record, sleep, moveTo, scrollBy, scrollToEl } from "./rec-lib.mjs";

const SITE = process.env.SITE || "http://localhost:5181/glass-box/";
const only = process.argv.slice(2);
const want = (n) => !only.length || only.includes(n);
// An edited copy of decision 5 (one digit changed in evidence e3), made with the snippet in SCRIPT.md.
const TAMPERED = process.env.TAMPERED || fileURLToPath(new URL("./decision-5-edited.json", import.meta.url));
const TX14 = "FNnoN5ATzBAXeKEGgiZ6WGopHsLfmfKcQtHWcAKemDpKqFDCetr1zKq1t9fJuyd2AgAh73St48Td3naWN2CL7F4";
const PHALA_REPORT = "https://proof.t16z.com/reports/c2a535b7bde303f95dc46dd76bef0a70c52b73cb27fed5a20762583b8b3289b8";

const { browser, page } = await open();
const load = async (hash = "") => {
  await page.goto("about:blank");
  await page.goto(`${SITE}${hash}`, { waitUntil: "networkidle0" });
  await page.evaluate(() => document.fonts.ready);
  await sleep(600);
};

// 1. The page and the ledger, then a blocked trade and where its numbers come from.
if (want("tour")) {
  await load();
  await page.mouse.move(980, 560);
  await record(page, "tour", async () => {
    await sleep(3000);
    await scrollToEl(page, "#h-ledger", 1800, 40);
    await sleep(1500);
    await moveTo(page, '.ledger a[href="#14"]', { scroll: false });
    await sleep(1400);
    await scrollBy(page, 520, 1600);
    await sleep(500);
    await moveTo(page, '.ledger a[href="#6"]', { scroll: false });
    await sleep(900);
    await moveTo(page, '.ledger a[href="#5"]', { click: true, scroll: false });
    await sleep(2200);
    await scrollToEl(page, "#decision", 1200, 30);
    await sleep(3500);
    await scrollToEl(page, ".limits", 1500, 120);
    await sleep(1200);
    await moveTo(page, ".limits tr.is-blocking td", { scroll: false });
    await sleep(3200);
    await moveTo(page, ".reasoning .fn", { click: true });
    await sleep(1800);
    await scrollBy(page, -240, 900);
    await sleep(400);
    await moveTo(page, ".notes li:target strong", { scroll: false });
    await sleep(2400);
  });
}

// 2. The decision signed inside the enclave, and the in-browser checks, including against Solana.
if (want("checks")) {
  await load("#14");
  await page.mouse.move(980, 400);
  await record(page, "checks", async () => {
    await scrollToEl(page, "#decision", 1400, 30);
    await sleep(2200);
    await scrollToEl(page, ".signer", 1300, 260);
    await sleep(800);
    await moveTo(page, ".signer strong", { scroll: false });
    await sleep(3200);
    await scrollToEl(page, ".verify", 1500, 40);
    await sleep(800);
    await moveTo(page, ".verify .button", { click: true, scroll: false });
    await sleep(1600);
    await scrollBy(page, 420, 1800);
    await page.waitForSelector(".result", { timeout: 30000 });
    await sleep(400);
    await scrollToEl(page, ".result", 1500, 560);
    await sleep(4200);
  });
}

// 3. The prompt-injection attempt and the agent's own account of ignoring it.
if (want("injection")) {
  await load("#12");
  await page.mouse.move(1200, 300);
  await record(page, "injection", async () => {
    await scrollToEl(page, "#decision", 1300, 30);
    await sleep(1200);
    await scrollToEl(page, ".aside", 1400, 200);
    await sleep(800);
    await moveTo(page, ".aside .muted", { scroll: false });
    await sleep(3000);
    await moveTo(page, ".reasoning", { scroll: false, dy: 60 });
    await sleep(3000);
  });
}

// 4. Tamper test: open an edited copy of decision 5 and watch the checks catch it.
if (want("tamper")) {
  await load("#5");
  await page.mouse.move(900, 300);
  await record(page, "tamper", async () => {
    await sleep(1200);
    await moveTo(page, ".open-file", { scroll: false });
    await sleep(500);
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.mouse.down().then(() => page.mouse.up())]);
    await chooser.accept([TAMPERED]);
    await sleep(1800);
    await scrollToEl(page, "#decision", 900, 30);
    await sleep(2200);
    await scrollToEl(page, ".verify", 1500, 40);
    await moveTo(page, ".verify .button", { click: true, scroll: false });
    await page.waitForSelector(".result", { timeout: 30000 });
    await sleep(300);
    await scrollToEl(page, ".checks", 1500, 24);
    await sleep(1000);
    await moveTo(page, ".checks li.fail", { scroll: false });
    await sleep(2200);
    await moveTo(page, ".result", { scroll: false });
    await sleep(3400);
  });
}

// 5. The receipt transaction on Solana Explorer.
if (want("explorer")) {
  await page.goto(`https://explorer.solana.com/tx/${TX14}?cluster=devnet`, { waitUntil: "networkidle2", timeout: 90000 });
  await sleep(5000);
  // Decline optional cookies (the privacy-preserving choice), so the banner doesn't cover the page.
  await page.evaluate(() => { const b = [...document.querySelectorAll("button, a")].find((n) => /^opt-?out$/i.test((n.textContent || "").trim())); b?.click(); });
  await sleep(800);
  await page.mouse.move(700, 300);
  await record(page, "explorer", async () => {
    await sleep(3000);
    const logs = await page.$$eval("h3, .card-header-title", (hs) => {
      const h = hs.find((n) => /log messages/i.test(n.textContent || ""));
      return h ? h.getBoundingClientRect().top + scrollY : null;
    });
    await scrollBy(page, logs ? logs - 120 - (await page.evaluate(() => scrollY)) : 900, 2200);
    await sleep(4500);
  });
}

// 6. Phala's independent verification of the enclave's Intel quote.
if (want("phala")) {
  await page.goto(PHALA_REPORT, { waitUntil: "networkidle2", timeout: 90000 });
  await sleep(5000);
  await page.mouse.move(700, 300);
  await record(page, "phala", async () => {
    await sleep(2500);
    // Show the report data as hex: it is sha256("glass-box/agent-key/v1:" + agent key), padded.
    const hexBtn = await page.evaluateHandle(() => [...document.querySelectorAll("button, span, div")].find((n) => n.children.length === 0 && /^show hex$/i.test((n.textContent || "").trim())));
    const box = hexBtn.asElement() ? await hexBtn.asElement().boundingBox() : null;
    if (box) { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 26 }); await sleep(300); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); }
    await sleep(2600);
    // Then the app measurement, RTMR3.
    const y = await page.evaluate(() => { const n = [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && (e.textContent || "").trim() === "RTMR3"); return n ? n.getBoundingClientRect().top : null; });
    await scrollBy(page, y ? y - 330 : 900, 2200);
    await sleep(3500);
  });
}

await browser.close();
