// The companion: a small always-on-top window for Second Brain.
// It shows pet.html from the local Second Brain server and starts that server if it is not already running.
"use strict";
const { app, BrowserWindow, screen, shell, ipcMain, powerMonitor } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");

const ROOT = path.join(__dirname, "..");
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")); } catch (e) {}
const PORT = Number(process.env.PORT || cfg.port || 4173);
const ORIGIN = "http://localhost:" + PORT;
const SIZES = { idle: [230, 200], bubble: [340, 330], chat: [360, 520] };
let W = SIZES.idle[0], H = SIZES.idle[1];

let win = null, busy = false, stay = false, walking = false, dir = -1, phaseUntil = 0;

// Where the companion was last dropped (its bottom-right corner), kept between runs.
const SPOT_FILE = path.join(ROOT, "companion-position.json");
let dragFrom = null;
function savedSpot() {
  try {
    const s = JSON.parse(fs.readFileSync(SPOT_FILE, "utf8"));
    const a = screen.getDisplayNearestPoint({ x: s.r - 40, y: s.b - 40 }).workArea;
    if (s.r - W >= a.x - 4 && s.r <= a.x + a.width + 4 && s.b - H >= a.y - 4 && s.b <= a.y + a.height + 4) return { x: s.r - W, y: s.b - H };
  } catch (e) {}
  return null;
}

function ensureServer(done) {
  http.get(ORIGIN + "/api/pet/line", r => { r.resume(); done(); }).on("error", () => {
    process.env.NO_OPEN = "1"; process.env.SB_EMBEDDED = "1";
    try { require(path.join(ROOT, "server.js")); } catch (e) { console.error(e); }
    setTimeout(done, 700);
  });
}

function create() {
  const area = screen.getPrimaryDisplay().workArea, spot = savedSpot();
  win = new BrowserWindow({
    width: W, height: H, x: spot ? spot.x : area.x + area.width - W - 24, y: spot ? spot.y : area.y + area.height - H,
    frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    alwaysOnTop: true, title: "Companion",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false }
  });
  win.setAlwaysOnTop(true, "floating");
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith(ORIGIN)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(ORIGIN + "/pet.html")) e.preventDefault(); });
  win.loadURL(ORIGIN + "/pet.html");
  win.on("closed", () => { win = null; });
}

// A slow stroll along the bottom of the screen, with long rests. Stops while it is speaking or told to stay.
function tick() {
  if (!win || win.isDestroyed()) return;
  const now = Date.now();
  if (now > phaseUntil) {
    walking = !walking;
    phaseUntil = now + (walking ? 4000 + Math.random() * 7000 : 15000 + Math.random() * 45000);
    if (walking && Math.random() < 0.5) dir = -dir;
  }
  const move = walking && !busy && !stay && !dragFrom;
  if (move) {
    const [x, y] = win.getPosition();
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    let nx = x + dir;
    if (nx < area.x) { nx = area.x; dir = 1; }
    if (nx > area.x + area.width - W) { nx = area.x + area.width - W; dir = -1; }
    win.setPosition(nx, y);
  }
  if (tick.last !== move) { tick.last = move; win.webContents.send("pet-walk", move); }
}

// It notices when you come back after being away from the computer for 20 minutes or more.
let awaySince = 0;
function watchIdle() {
  if (!win || win.isDestroyed()) return;
  const idle = powerMonitor.getSystemIdleTime(); // seconds
  if (idle >= 20 * 60) { if (!awaySince) awaySince = Date.now() - idle * 1000; }
  else if (awaySince && idle < 30) { const minutes = Math.round((Date.now() - awaySince) / 60000); awaySince = 0; win.webContents.send("pet-back", minutes); }
}

ipcMain.on("pet-busy", (e, v) => { busy = v; });
// Dragging: the page sends how far the mouse has moved since the grab, and the window follows, kept on screen.
ipcMain.on("pet-drag-start", () => { if (win && !win.isDestroyed()) dragFrom = win.getBounds(); });
ipcMain.on("pet-drag", (e, dx, dy) => {
  if (!win || win.isDestroyed() || !dragFrom) return;
  let x = Math.round(dragFrom.x + (Number(dx) || 0)), y = Math.round(dragFrom.y + (Number(dy) || 0));
  const area = screen.getDisplayNearestPoint({ x: x + W - 60, y: y + H - 60 }).workArea;
  x = Math.max(area.x - W + 130, Math.min(x, area.x + area.width - W)); y = Math.max(area.y - H + 130, Math.min(y, area.y + area.height - H));
  win.setBounds({ x, y, width: W, height: H });
});
ipcMain.on("pet-drag-end", () => {
  if (!win || win.isDestroyed() || !dragFrom) return;
  dragFrom = null; const b = win.getBounds();
  try { fs.writeFileSync(SPOT_FILE, JSON.stringify({ r: b.x + b.width, b: b.y + b.height })); } catch (err) {}
});
// The window is only as big as what it is showing, so the rest of the desktop stays clickable. Its corner stays put.
ipcMain.on("pet-size", (e, mode) => {
  if (!win || win.isDestroyed() || !SIZES[mode]) return;
  const b = win.getBounds(), nw = SIZES[mode][0], nh = SIZES[mode][1];
  const area = screen.getDisplayMatching(b).workArea;
  let x = b.x + b.width - nw, y = b.y + b.height - nh;
  x = Math.max(area.x, Math.min(x, area.x + area.width - nw)); y = Math.max(area.y, Math.min(y, area.y + area.height - nh));
  W = nw; H = nh;
  win.setResizable(true); win.setBounds({ x, y, width: nw, height: nh }); win.setResizable(false);
});
ipcMain.on("pet-stay", (e, v) => { stay = v; });
ipcMain.on("pet-open", (e, url) => { if (url.startsWith(ORIGIN)) shell.openExternal(url); });
ipcMain.on("pet-quit", () => app.quit());

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win) win.show(); });
  app.whenReady().then(() => ensureServer(() => { create(); setInterval(tick, 40); setInterval(watchIdle, 15000); }));
  app.on("window-all-closed", () => app.quit());
}
