/**
 * build/icon.svg から build/icon.png (1024px) と build/icon.ico (16〜256px) を作る。
 * electron-builder は build/icon.ico を exe のアイコンに使う。
 * 画面のファビコン (src/web/public/icon.png)・ウィンドウ・タスクトレイ (src/web/public/icon.ico) も同じものを使う。
 *
 * SVG の描画に Playwright (Chromium) を使う。プロジェクトの依存には入れていないので、
 * 手元に無ければ `npx -p playwright node scripts/make-icon.mjs` などで実行する。
 * アイコンを変えるときだけ実行し、生成物はコミットする。
 */
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

// require は NODE_PATH (グローバルに入れた playwright) も探すので、import ではなく require で読む
const {chromium} = createRequire(import.meta.url)("playwright");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const svg = fs.readFileSync(path.join(root, "build/icon.svg"), "utf8");
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

const browser = await chromium.launch();
const page = await browser.newPage({deviceScaleFactor: 1});
const render = async (size) => {
	await page.setViewportSize({width: size, height: size});
	await page.setContent(
		`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
	);
	return page.screenshot({omitBackground: true, type: "png"});
};

const pngs = [];
for (const size of ICO_SIZES) pngs.push(await render(size));
const big = await render(1024);
const web = await render(192);
await browser.close();

// ICO: ヘッダ 6 バイト + エントリ 16 バイト × n + PNG データ (Vista 以降は PNG 埋め込み可)
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
const entries = [];
let offset = 6 + 16 * pngs.length;
pngs.forEach((png, i) => {
	const size = ICO_SIZES[i];
	const e = Buffer.alloc(16);
	e.writeUInt8(size >= 256 ? 0 : size, 0);
	e.writeUInt8(size >= 256 ? 0 : size, 1);
	e.writeUInt8(0, 2);
	e.writeUInt8(0, 3);
	e.writeUInt16LE(1, 4);
	e.writeUInt16LE(32, 6);
	e.writeUInt32LE(png.length, 8);
	e.writeUInt32LE(offset, 12);
	offset += png.length;
	entries.push(e);
});

fs.writeFileSync(
	path.join(root, "build/icon.ico"),
	Buffer.concat([header, ...entries, ...pngs]),
);
fs.writeFileSync(path.join(root, "build/icon.png"), big);
fs.mkdirSync(path.join(root, "src/web/public"), {recursive: true});
fs.writeFileSync(path.join(root, "src/web/public/icon.png"), web);
// Electron のタスクトレイ用 (Windows は ico を渡すと表示倍率に合ったサイズを選ぶ)
fs.copyFileSync(
	path.join(root, "build/icon.ico"),
	path.join(root, "src/web/public/icon.ico"),
);
console.log(
	"build/icon.ico, build/icon.png, src/web/public/icon.png を作りました",
);
