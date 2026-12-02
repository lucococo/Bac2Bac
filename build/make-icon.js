// Renders build/icon.svg (and icon-small.svg for <= 32 px) to PNGs and packs them into build/icon.ico.
// Run with:  npm run icon
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const SIZES = [16, 24, 32, 48, 64, 128, 256];
app.disableHardwareAcceleration();

// Draws the SVG on a canvas inside a hidden page (keeps transparency, no screen capture needed).
async function render(win, svgFile, size) {
  const svg = fs.readFileSync(path.join(__dirname, svgFile), "utf8");
  const dataUrl = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = ${size};
      const ctx = c.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, ${size}, ${size});
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = "data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}";
  })`);
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);   // planes
    e.writeUInt16LE(32, 6);  // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html,<html><body></body></html>");
  const pngs = [];
  for (const size of SIZES) {
    pngs.push({ size, data: await render(win, size <= 32 ? "icon-small.svg" : "icon.svg", size) });
  }
  win.destroy();
  fs.writeFileSync(path.join(__dirname, "icon.png"), pngs.at(-1).data);
  fs.writeFileSync(path.join(__dirname, "icon.ico"), ico(pngs));
  console.log(`build/icon.ico written (${SIZES.join(", ")} px)`);
  app.quit();
});
