import path from "node:path";
import {
	app,
	BrowserWindow,
	Menu,
	Tray,
	nativeImage,
	shell,
	dialog,
} from "electron";
import {startServer, type RunningServer} from "../server/server";
import type {AppConfig} from "../shared/types";

/**
 * Electron のエントリ。中身は src/server/server.ts をそのまま起動して、
 * その画面をウィンドウで開くだけ (WING との通信はすべて Node 側で行う)。
 */

// メーター受信 UDP ポートを取り合わないよう多重起動を禁止
if (!app.requestSingleInstanceLock()) {
	app.quit();
}

let server: RunningServer | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
/** 設定「最小化したらタスクトレイに入れる」 */
let minimizeToTray = false;

const webDir = path.join(__dirname, "../../web");

/** ウィンドウを前面に戻す (トレイから / 多重起動時) */
const showWindow = () => {
	if (!win) return;
	win.show();
	if (win.isMinimized()) win.restore();
	win.focus();
};

const createTray = () => {
	// Windows は ico を渡すと表示倍率に合ったサイズが使われる
	const icon = nativeImage.createFromPath(
		path.join(webDir, process.platform === "win32" ? "icon.ico" : "icon.png"),
	);
	const t = new Tray(icon);
	t.setToolTip("WING Routing Monitor");
	t.setContextMenu(
		Menu.buildFromTemplate([
			{label: "ウィンドウを表示", click: showWindow},
			{
				label: "ブラウザで開く",
				click: () => server && void shell.openExternal(server.url),
			},
			{type: "separator"},
			{label: "終了", click: () => app.quit()},
		]),
	);
	t.on("click", showWindow);
	return t;
};

/**
 * デスクトップ用の設定を反映する。起動時と、画面から設定を保存したときに呼ぶ。
 * トレイのアイコンは設定が ON の間だけ出す。
 */
const applyDesktopConfig = (config: AppConfig) => {
	minimizeToTray = config.desktop.minimizeToTray;
	if (minimizeToTray) {
		tray ??= createTray();
	} else {
		tray?.destroy();
		tray = null;
		// トレイに入ったまま OFF にされたら、戻す手段が無くなるので表示する
		if (win && !win.isVisible()) showWindow();
	}
};

const createWindow = (url: string) => {
	win = new BrowserWindow({
		width: 1600,
		height: 900,
		backgroundColor: "#0f1115",
		title: "WING Routing Monitor",
		// パッケージ版は exe のアイコン (build/icon.ico) が使われる。npm start のときのためにも指定する
		icon: path.join(__dirname, "../../web/icon.png"),
		autoHideMenuBar: true,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	// 外部リンクは既定ブラウザで開く
	win.webContents.setWindowOpenHandler(({url: target}) => {
		void shell.openExternal(target);
		return {action: "deny"};
	});
	void win.loadURL(url);
	// 設定が ON なら、最小化したウィンドウを隠してタスクバーから消す (トレイから戻す)
	win.on("minimize", () => {
		if (minimizeToTray && tray) win?.hide();
	});
	win.on("closed", () => {
		win = null;
	});
};

app.on("second-instance", () => {
	showWindow();
});

app.whenReady().then(async () => {
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			{
				label: "表示",
				submenu: [
					{role: "reload", label: "再読み込み"},
					{role: "togglefullscreen", label: "全画面"},
					{role: "zoomIn", label: "拡大"},
					{role: "zoomOut", label: "縮小"},
					{role: "resetZoom", label: "等倍"},
					{type: "separator"},
					{role: "toggleDevTools", label: "開発者ツール"},
				],
			},
			{
				label: "設定ファイル",
				submenu: [
					{
						label: "保存場所を開く",
						click: () => void shell.openPath(app.getPath("userData")),
					},
				],
			},
		]),
	);

	try {
		server = await startServer({
			configPath: path.join(app.getPath("userData"), "config.json"),
			staticDir: webDir,
			desktopApp: true,
			onConfigChange: applyDesktopConfig,
		});
		createWindow(server.url);
		applyDesktopConfig(server.getConfig());
	} catch (err) {
		dialog.showErrorBox(
			"WING Routing Monitor",
			`起動できませんでした: ${(err as Error).message}`,
		);
		app.quit();
	}
});

app.on("window-all-closed", () => {
	app.quit();
});

app.on("before-quit", () => {
	void server?.close();
});
