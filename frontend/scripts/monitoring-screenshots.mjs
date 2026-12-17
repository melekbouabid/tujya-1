// Drive the Monitoring page and the Scanner drift banner and save screenshots, after
// `python -m src.data.drift_demo --api http://127.0.0.1:8000 --only dark`. The Monitoring page
// is shot as an administrator (its Reset window button); a member must not see that button.
//   BASE=http://localhost:8080 node scripts/monitoring-screenshots.mjs
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:5173";
const OUT = resolve(process.env.OUT ?? "../docs/screenshots");
const USER = [process.env.DEMO_EMAIL ?? "user@gmail.com", process.env.DEMO_PASSWORD ?? "user"];
const ADMIN = [process.env.ADMIN_EMAIL ?? "admin@gmail.com", process.env.ADMIN_PASSWORD ?? "admin"];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function shot(page, name, options = {}) {
  await page.waitForTimeout(900); // entrance animations
  await page.screenshot({ path: join(OUT, name), type: "jpeg", quality: 80, ...options });
  console.log(`  ${name}`);
}

async function signIn(browser, [email, password]) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, locale: "en-US" });
  page.on("pageerror", (error) => console.error("page error:", error.message));
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/(home|admin)/);
  await page.addStyleTag({ content: ".topbar { position: static !important; }" });
  return page;
}

async function openMonitoring(page) {
  await page.goto(`${BASE}/monitoring`);
  await page.addStyleTag({ content: ".topbar { position: static !important; }" });
  await page.getByRole("heading", { name: "Monitoring" }).waitFor();
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

const member = await signIn(browser, USER);
const report = await (await member.request.get(`${BASE}/monitoring/drift`)).json();
check(report.status === "drift", `the API window is not in drift (${report.status}): send a scenario first`);
await openMonitoring(member);
await member.getByRole("button", { name: "Refresh" }).waitFor();
check((await member.getByRole("button", { name: "Reset window" }).count()) === 0, "a member sees Reset window");

const page = await signIn(browser, ADMIN);
await openMonitoring(page);
await page.getByRole("button", { name: "Reset window" }).waitFor();
const rows = page.locator("table.table tbody tr");
await rows.first().waitFor({ timeout: 30_000 });
check((await rows.count()) === 8, "the table does not show the eight statistics");
const summary = await page.getByRole("region", { name: "Drift summary" }).innerText();
check(summary.includes("Drift"), "the summary does not say Drift");
for (const feature of report.drifted) {
  check((await page.locator("table.table").innerText()).includes(feature), `${feature} missing`);
}
await shot(page, "30-monitoring-drift.jpg", { fullPage: true });

await member.getByRole("link", { name: "Scanner" }).click();
const banner = member.getByRole("alert").filter({ hasText: "Data drift" });
await banner.waitFor({ timeout: 30_000 });
await shot(member, "31-scan-drift-banner.jpg");

await browser.close();
