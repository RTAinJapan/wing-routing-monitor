import {useSyncExternalStore} from "react";
import type {
	AppConfig,
	ClientMessage,
	DiscoveredConsole,
	ScannedStrip,
	ServerMessage,
	StripState,
	WingStatus,
} from "../shared/types";
import {pushMeterFrame} from "./meters";

export type AppState = {
	connected: boolean;
	config: AppConfig | null;
	strips: Record<string, StripState>;
	status: WingStatus | null;
	discovery: {
		running: boolean;
		consoles: DiscoveredConsole[];
		error?: string;
	} | null;
	configError: string | null;
	version: string;
	/** サーバがデスクトップアプリの中で動いているか (デスクトップ用の設定を出すか) */
	desktopApp: boolean;
	/**
	 * 「WING から取り込む」で読んだ名前 (stripKey → 名前)。
	 * 取り込みで増えた行はポーリングが始まるまで strips に無いので、その間の表示に使う
	 */
	scannedNames: Record<string, string>;
};

let state: AppState = {
	connected: false,
	config: null,
	strips: {},
	status: null,
	discovery: null,
	configError: null,
	version: "",
	desktopApp: false,
	scannedNames: {},
};

const listeners = new Set<() => void>();
const setState = (patch: Partial<AppState>) => {
	state = {...state, ...patch};
	for (const l of listeners) l();
};

export const useAppState = <T>(selector: (s: AppState) => T): T =>
	useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		() => selector(state),
	);

let ws: WebSocket | null = null;

type ScanWaiter = {
	resolve: (strips: ScannedStrip[]) => void;
	reject: (err: Error) => void;
};
let scanWaiters: ScanWaiter[] = [];

const handle = (msg: ServerMessage) => {
	switch (msg.type) {
		case "hello": {
			const strips: Record<string, StripState> = {};
			for (const s of msg.strips) strips[`${s.kind}:${s.index}`] = s;
			setState({
				config: msg.config,
				strips,
				status: msg.status,
				version: msg.version,
				desktopApp: msg.desktopApp,
			});
			break;
		}
		case "config":
			setState({config: msg.config, configError: null});
			break;
		case "strips": {
			const strips = {...state.strips};
			for (const s of msg.strips) strips[`${s.kind}:${s.index}`] = s;
			setState({strips});
			break;
		}
		case "meters":
			pushMeterFrame(msg.frame);
			break;
		case "status": {
			// 接続先が変わったら前の卓の値を捨てる
			const reset = state.status && state.status.address !== msg.status.address;
			setState(
				reset
					? {status: msg.status, strips: {}, scannedNames: {}}
					: {status: msg.status},
			);
			break;
		}
		case "discovery":
			setState({
				discovery: {running: false, consoles: msg.consoles, error: msg.error},
			});
			break;
		case "configError":
			setState({configError: msg.message});
			break;
		case "scanResult": {
			if (!msg.error) {
				const scannedNames: Record<string, string> = {};
				for (const s of msg.strips) {
					scannedNames[`${s.kind}:${s.index}`] = s.name;
				}
				setState({scannedNames});
			}
			const waiters = scanWaiters;
			scanWaiters = [];
			for (const w of waiters) {
				if (msg.error) w.reject(new Error(msg.error));
				else w.resolve(msg.strips);
			}
			break;
		}
	}
};

export const connect = () => {
	const proto = location.protocol === "https:" ? "wss" : "ws";
	const sock = new WebSocket(`${proto}://${location.host}/ws`);
	ws = sock;
	sock.onopen = () => setState({connected: true});
	sock.onmessage = (ev) => {
		try {
			handle(JSON.parse(String(ev.data)) as ServerMessage);
		} catch (err) {
			console.error(err);
		}
	};
	sock.onclose = () => {
		if (ws === sock) ws = null;
		const waiters = scanWaiters;
		scanWaiters = [];
		for (const w of waiters) w.reject(new Error("サーバとの接続が切れました"));
		setState({connected: false});
		setTimeout(connect, 1000);
	};
};

const send = (msg: ClientMessage) => {
	if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
};

export const saveConfig = (config: AppConfig) =>
	send({type: "setConfig", config});

export const discover = () => {
	setState({discovery: {running: true, consoles: []}});
	send({type: "discover"});
};

/** WING の全ストリップの名前を読む (レイアウトの取り込み用。WING へは書き込まない) */
export const scanWing = (): Promise<ScannedStrip[]> =>
	new Promise((resolve, reject) => {
		if (ws?.readyState !== WebSocket.OPEN) {
			reject(new Error("サーバに接続していません"));
			return;
		}
		const first = scanWaiters.length === 0;
		scanWaiters.push({resolve, reject});
		if (first) send({type: "scanWing"});
	});
