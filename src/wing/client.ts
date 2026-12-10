import dgram from "node:dgram";
import net from "node:net";
import {EventEmitter} from "node:events";
import {parseDb} from "../shared/routing";
import {
	stripKey,
	type AppConfig,
	type MeterFrame,
	type ScannedStrip,
	type StripKind,
	type StripState,
	type WingConnectionConfig,
	type WingStatus,
} from "../shared/types";
import {decodeOsc, encodeOsc, oscValueString, type OscMessage} from "./osc";
import {parseNodeDump} from "./node-dump";
import {
	EMPTY_SOURCE_INFO,
	applySourceInfo,
	extractChannelSettings,
	parseSourceReply,
	sourceAddresses,
	sourceCapsFromChildren,
	sourceNodeKey,
	sourceKey,
	type ChannelSettings,
	type SourceInfo,
} from "../shared/channel-settings";
import {
	NameScan,
	parseChildList,
	scanRequests,
	supportsSourceName,
} from "./scan";
import {
	buildDeclarePort,
	buildMeterRenew,
	buildMeterRequest,
	parseMeterPacket,
	sortTargets,
	type MeterTarget,
} from "./native";

/**
 * WING から「センド設定・フェーダー・ミュート・メーター」を読み取るクライアント。
 * 書き込みは一切しない (読み取り専用)。
 *
 * 取得経路:
 *   1. OSC (UDP 2223) ポーリング
 *      - 低速: `/<kind>/<n> ,s *` ノードダンプ … センド (send/*, main/*)、mute、fdr、name、col を 1 パケットで取得
 *               ch / aux はソース連動名 `$name` `$col` も読む (WING が対応している場合のみ。FW 2.0 には無い)
 *      - 接続時: `/ch/1` の子一覧で `$name` の有無を調べる (分かるまで低速ポーリングのたびに再要求)
 *      - 高速: `$mute` / `$fdr` (ミュートグループ・DCA 込みの実効値。ダンプには含まれない)
 *      - 任意: `/*S~` イベント購読 (既定 OFF。WING の購読は 1 クライアント限定で他アプリと奪い合うため)
 *   2. メーター: TCP 2222 で要求 → 指定 UDP ポートに約 20Hz で届く
 *   3. 取り込み (画面の操作時のみ): 全ストリップの `name` / `$name` を個別に読む (scanNames)
 *
 * events:
 *   "strips" (StripState[])  変化したストリップ
 *   "meters" (MeterFrame)    メーター (最大 ~30Hz に間引き)
 *   "status" (WingStatus)
 *   "log"    (string)
 */

const METER_REPORT_ID = 0x57524d31; // "WRM1" (nodecg 側の report id 2 とは別)
const KEEP_PARAM = /^(send|main)\//;

type StripRecord = {
	kind: StripKind;
	index: number;
	params: Record<string, string>;
	name: string;
	srcName: string | null;
	color: number | null;
	srcColor: number | null;
	mute: boolean | null;
	effMute: number | null;
	fader: number | null;
	effFader: number | null;
	updatedAt: number;
	dumpLoaded: boolean;
	/** ch / aux の入力まわりの設定 (ゲイン / ファンタムは sources から補う) */
	settings: ChannelSettings | null;
	lastSerialized: string;
};

const STRIP_ADDR = /^\/(ch|aux|bus|main|mtx)\/(\d+)(?:\/(.+))?$/;

export class WingClient extends EventEmitter {
	private config: WingConnectionConfig;
	private targets: MeterTarget[] = [];
	private watched = new Set<string>();
	private strips = new Map<string, StripRecord>();
	/** 入力ソース (`/io/in/<grp>/<in>`) のゲイン / ファンタム / 極性 / モード。キーは "A:1" */
	private sources = new Map<string, SourceInfo>();

	private osc: dgram.Socket | null = null;
	private meterSock: dgram.Socket | null = null;
	private tcp: net.Socket | null = null;
	private timers: NodeJS.Timeout[] = [];
	private reconnectTimer: NodeJS.Timeout | null = null;
	private reconnectDelay = 1000;
	private generation = 0;

	private sendQueue: Array<{key: string; buf: Buffer}> = [];
	private queuedAddrs = new Set<string>();
	private pumpTimer: NodeJS.Timeout | null = null;

	private pendingMeters: MeterFrame = {};
	private meterFlushTimer: NodeJS.Timeout | null = null;
	private dirty = new Set<string>();
	private dirtyTimer: NodeJS.Timeout | null = null;

	private status: WingStatus = {
		address: "",
		osc: "disabled",
		oscLastRxAt: null,
		meter: "disabled",
		meterLastRxAt: null,
		consoleInfo: "",
		eventSubscription: false,
		lastError: "",
	};
	private lastStatusJson = "";
	private slowCycle = 0;
	/** ソース連動名 `$name` / `$col` に対応しているか。null = まだ分からない */
	private sourceNames: boolean | null = null;
	private scan: {
		scan: NameScan;
		finish: () => void;
		abort: (reason: string) => void;
	} | null = null;

	constructor(config: AppConfig) {
		super();
		this.config = config.wing;
		this.setTargets(WingClient.collectTargets(config));
	}

	private setTargets(targets: MeterTarget[]) {
		this.targets = targets;
		this.watched = new Set(targets.map((t) => stripKey(t.kind, t.index)));
	}

	/** 行・列から監視対象ストリップを重複なく列挙 */
	static collectTargets(config: AppConfig): MeterTarget[] {
		const seen = new Set<string>();
		const out: MeterTarget[] = [];
		for (const s of [...config.rows, ...config.columns]) {
			const k = stripKey(s.kind, s.index);
			if (seen.has(k)) continue;
			seen.add(k);
			out.push({kind: s.kind, index: s.index});
		}
		return sortTargets(out);
	}

	getStatus(): WingStatus {
		return {...this.status};
	}

	getStrips(): StripState[] {
		return [...this.strips.values()].map((r) => this.toState(r));
	}

	start() {
		this.connect();
	}

	/**
	 * 全ストリップ (ch/aux/bus/main/mtx) の名前を読む。レイアウトの取り込み用で、読み取りのみ。
	 * 取りこぼし対策として途中で未応答のものを 1 回だけ再要求し、timeoutMs で打ち切る。
	 */
	scanNames(timeoutMs = 3000): Promise<ScannedStrip[]> {
		if (!this.osc || !this.config.address) {
			return Promise.reject(new Error("WING のアドレスが未設定です"));
		}
		if (this.scan) return Promise.reject(new Error("取り込み中です"));
		return new Promise((resolve, reject) => {
			// 対応が分からないうちは $name も要求する (無応答ならタイムアウトまで待つ)
			const scan = new NameScan(
				scanRequests({sourceName: this.sourceNames !== false}),
			);
			const timers: NodeJS.Timeout[] = [];
			const end = () => {
				for (const t of timers) clearTimeout(t);
				if (this.scan?.scan === scan) this.scan = null;
			};
			const finish = () => {
				end();
				if (scan.received === 0) {
					reject(new Error("WING から応答がありません"));
				} else {
					resolve(scan.result());
				}
			};
			this.scan = {
				scan,
				finish,
				abort: (reason) => {
					end();
					reject(new Error(reason));
				},
			};
			timers.push(
				setTimeout(() => {
					for (const r of scan.missing()) this.enqueue(r.address);
				}, timeoutMs / 3),
				setTimeout(finish, timeoutMs),
			);
			for (const r of scan.requests) this.enqueue(r.address);
		});
	}

	stop() {
		this.generation++;
		this.teardown();
		this.removeAllListeners();
	}

	/** 設定変更を反映。接続先が変わったら張り直し、監視対象だけ変わったら再要求のみ */
	updateConfig(config: AppConfig) {
		const prev = this.config;
		const prevTargets = JSON.stringify(this.targets);
		this.config = config.wing;
		this.setTargets(WingClient.collectTargets(config));

		const connKeys: Array<keyof WingConnectionConfig> = [
			"address",
			"oscPort",
			"tcpPort",
			"meterPort",
			"pollIntervalMs",
			"fastPollIntervalMs",
			"useEventSubscription",
		];
		if (connKeys.some((k) => prev[k] !== this.config[k])) {
			this.connect();
			return;
		}
		if (prevTargets !== JSON.stringify(this.targets)) {
			this.sendMeterRequest();
			this.pollSlow();
		}
	}

	// ------------------------------------------------------------------
	// 接続管理
	// ------------------------------------------------------------------

	private teardown() {
		this.scan?.abort("接続が切り替わったため取り込みを中断しました");
		for (const t of this.timers) clearInterval(t);
		this.timers = [];
		for (const t of [
			this.reconnectTimer,
			this.pumpTimer,
			this.meterFlushTimer,
			this.dirtyTimer,
		]) {
			if (t) clearTimeout(t);
		}
		this.reconnectTimer = this.pumpTimer = null;
		this.meterFlushTimer = this.dirtyTimer = null;
		this.sendQueue = [];
		this.queuedAddrs.clear();
		if (this.tcp) {
			this.tcp.removeAllListeners();
			this.tcp.on("error", () => undefined);
			this.tcp.destroy();
			this.tcp = null;
		}
		for (const s of [this.osc, this.meterSock]) {
			if (!s) continue;
			s.removeAllListeners();
			s.on("error", () => undefined);
			try {
				s.close();
			} catch {
				/* already closed */
			}
		}
		this.osc = this.meterSock = null;
	}

	private connect() {
		this.teardown();
		const gen = ++this.generation;
		const alive = () => gen === this.generation;
		const cfg = this.config;

		this.strips.clear();
		this.sourceNames = null;
		this.sources.clear();
		this.patchStatus({
			address: cfg.address,
			osc: cfg.address ? "waiting" : "disabled",
			meter: cfg.address ? "waiting" : "disabled",
			oscLastRxAt: null,
			meterLastRxAt: null,
			consoleInfo: "",
			eventSubscription: false,
			lastError: "",
		});
		if (!cfg.address) {
			this.log("WING のアドレスが未設定です");
			return;
		}

		// ---- OSC ----
		const osc = dgram.createSocket("udp4");
		this.osc = osc;
		osc.on("message", (msg) => {
			if (!alive()) return;
			const m = decodeOsc(msg);
			if (m) this.handleOsc(m);
		});
		osc.on("error", (err) => {
			if (!alive()) return;
			this.log(`OSC UDP エラー: ${err.message}`);
			this.patchStatus({lastError: `OSC: ${err.message}`});
		});
		osc.bind(0, () => {
			if (!alive()) return;
			this.pollSlow();
			this.pollFast();
			if (cfg.useEventSubscription) this.subscribeEvents();
		});

		this.timers.push(
			setInterval(() => alive() && this.pollSlow(), cfg.pollIntervalMs),
			setInterval(() => alive() && this.pollFast(), cfg.fastPollIntervalMs),
			setInterval(() => alive() && this.checkHealth(), 1000),
		);
		if (cfg.useEventSubscription) {
			// 購読は 10 秒で切れるので 8 秒ごとに更新
			this.timers.push(
				setInterval(() => alive() && this.subscribeEvents(), 8000),
			);
		}

		// ---- メーター受信 UDP ----
		const ms = dgram.createSocket({type: "udp4", reuseAddr: false});
		this.meterSock = ms;
		ms.on("message", (msg) => {
			if (alive()) this.handleMeterPacket(msg);
		});
		ms.on("error", (err) => {
			if (!alive()) return;
			const msg = `メーター受信ポート ${cfg.meterPort} を開けません: ${err.message}`;
			this.log(msg);
			this.patchStatus({lastError: msg});
		});
		ms.bind(cfg.meterPort);

		this.connectTcp(gen);
		// メーター要求は 5 秒で失効するので 3 秒ごとに延長
		this.timers.push(
			setInterval(() => {
				const tcp = this.tcp;
				if (!alive() || !tcp || tcp.destroyed || tcp.connecting) return;
				tcp.write(buildMeterRenew(METER_REPORT_ID));
			}, 3000),
		);
	}

	private connectTcp(gen: number) {
		const alive = () => gen === this.generation;
		const cfg = this.config;
		const sock = net.createConnection({host: cfg.address, port: cfg.tcpPort});
		this.tcp = sock;
		sock.setNoDelay(true);
		sock.on("connect", () => {
			if (!alive()) return;
			this.reconnectDelay = 1000;
			this.log(`TCP ${cfg.address}:${cfg.tcpPort} 接続`);
			this.sendMeterRequest();
		});
		// 受信データは使わないが読み捨てないとバッファが溜まる
		sock.on("data", () => undefined);
		sock.on("error", (err) => {
			if (!alive()) return;
			this.patchStatus({lastError: `TCP: ${err.message}`});
		});
		sock.on("close", () => {
			if (!alive()) return;
			this.tcp = null;
			const delay = this.reconnectDelay;
			this.reconnectDelay = Math.min(delay * 2, 10000);
			this.log(`TCP 切断。${delay}ms 後に再接続`);
			this.reconnectTimer = setTimeout(() => {
				if (alive()) this.connectTcp(gen);
			}, delay);
		});
	}

	private sendMeterRequest() {
		const tcp = this.tcp;
		if (!tcp || tcp.destroyed || tcp.connecting) return;
		tcp.write(buildDeclarePort(this.config.meterPort));
		tcp.write(buildMeterRequest(METER_REPORT_ID, this.targets));
	}

	// ------------------------------------------------------------------
	// OSC 送信 (簡易レート制御)
	// ------------------------------------------------------------------

	private enqueue(address: string, dumpRequest = false) {
		const key = dumpRequest ? `${address} *` : address;
		if (this.queuedAddrs.has(key)) return;
		this.queuedAddrs.add(key);
		const buf = dumpRequest
			? encodeOsc(address, [{type: "s", value: "*"}])
			: encodeOsc(address);
		this.sendQueue.push({key, buf});
		this.pump();
	}

	/** 一度に大量の UDP を投げると取りこぼすので 2ms ごとに 8 パケットずつ送る */
	private pump() {
		if (this.pumpTimer) return;
		const step = () => {
			this.pumpTimer = null;
			const osc = this.osc;
			if (!osc) return;
			const {address, oscPort} = this.config;
			for (let i = 0; i < 8 && this.sendQueue.length > 0; i++) {
				const {key, buf} = this.sendQueue.shift()!;
				this.queuedAddrs.delete(key);
				osc.send(buf, oscPort, address, (err) => {
					if (err) this.patchStatus({lastError: `OSC 送信: ${err.message}`});
				});
			}
			if (this.sendQueue.length > 0) this.pumpTimer = setTimeout(step, 2);
		};
		this.pumpTimer = setTimeout(step, 0);
	}

	private pollSlow() {
		this.slowCycle++;
		this.enqueue("/?");
		// 引数なしで読むと子一覧が返る。$name / $col があるかを調べる
		if (this.sourceNames === null) this.enqueue("/ch/1");
		for (const t of this.targets) {
			const base = `/${t.kind}/${t.index}`;
			this.enqueue(base, true);
			if ((t.kind === "ch" || t.kind === "aux") && this.sourceNames) {
				this.enqueue(`${base}/$name`);
				this.enqueue(`${base}/$col`);
			}
			// チャンネル設定ビュー用: つながっている入力ソースのゲイン / ファンタム
			const rec = this.strips.get(stripKey(t.kind, t.index));
			const src = rec?.settings?.source ?? null;
			const info = src ? this.sources.get(sourceKey(src)) : undefined;
			for (const a of sourceAddresses(src, info)) {
				this.enqueue(a);
			}
		}
	}

	private pollFast() {
		for (const t of this.targets) {
			const base = `/${t.kind}/${t.index}`;
			this.enqueue(`${base}/$mute`);
			this.enqueue(`${base}/$fdr`);
		}
	}

	private subscribeEvents() {
		// 仕様書の表記 "/*S~" の "~" は NUL バイトのこと。実アドレスは "/*S"
		this.enqueue("/*S");
		this.patchStatus({eventSubscription: true});
	}

	// ------------------------------------------------------------------
	// 受信処理
	// ------------------------------------------------------------------

	private handleOsc(m: OscMessage) {
		const now = Date.now();
		if (this.status.osc === "ok") this.status.oscLastRxAt = now;
		else this.patchStatus({osc: "ok", oscLastRxAt: now});

		if (m.address === "/?") {
			const v = m.args[0];
			if (typeof v === "string") this.patchStatus({consoleInfo: v});
			return;
		}

		if (m.address === "/ch/1") {
			const children = parseChildList(m.args);
			if (children) {
				const supported = supportsSourceName(children);
				if (this.sourceNames !== supported) {
					this.sourceNames = supported;
					this.log(
						supported
							? "この WING はソース連動名 ($name / $col) に対応しています"
							: "この WING には $name / $col がありません (FW 2.0 など)。name / col を使います",
					);
				}
				return;
			}
		}

		if (this.scan) {
			const v = oscValueString(m);
			if (v !== undefined && this.scan.scan.handle(m.address, v)) {
				if (this.scan.scan.done) this.scan.finish();
			}
		}

		if (m.address.startsWith("/io/in/")) {
			// ソースのノードを引数なしで読んだ応答 = 子一覧。持っている値 (g / vph / pol) を覚える
			const nodeKey = sourceNodeKey(m.address);
			const children = nodeKey ? parseChildList(m.args) : null;
			const v = oscValueString(m);
			const r =
				nodeKey && children
					? {key: nodeKey, patch: {has: sourceCapsFromChildren(children)}}
					: v === undefined
						? null
						: parseSourceReply(m.address, v);
			if (!r) return;
			const cur = this.sources.get(r.key) ?? EMPTY_SOURCE_INFO;
			const next = {...cur, ...r.patch};
			if (
				(Object.keys(r.patch) as Array<keyof SourceInfo>).every(
					(k) => JSON.stringify(next[k]) === JSON.stringify(cur[k]),
				)
			) {
				return;
			}
			this.sources.set(r.key, next);
			for (const rec of this.strips.values()) {
				const src = rec.settings?.source;
				if (src && sourceKey(src) === r.key) this.markDirty(rec);
			}
			return;
		}

		const match = STRIP_ADDR.exec(m.address);
		if (!match) return;
		const kind = match[1] as StripKind;
		const index = Number(match[2]);
		const rest = match[3];
		// イベント購読時は画面に無いストリップの変更も届くので捨てる
		if (!this.watched.has(stripKey(kind, index))) return;
		const rec = this.getRecord(kind, index);
		rec.updatedAt = now;

		if (rest === undefined) {
			// ノードダンプ応答: 1 つの文字列引数
			const dump = m.args[0];
			if (typeof dump !== "string" || !dump.includes("=")) return;
			const flat = parseNodeDump(dump);
			const params: Record<string, string> = {};
			for (const [k, v] of Object.entries(flat)) {
				if (KEEP_PARAM.test(k)) params[k] = v;
			}
			rec.params = params;
			rec.dumpLoaded = true;
			if (kind === "ch" || kind === "aux") {
				rec.settings = extractChannelSettings(flat);
			}
			if ("name" in flat) rec.name = flat["name"] ?? "";
			if ("col" in flat) rec.color = toInt(flat["col"]);
			if ("mute" in flat) rec.mute = toInt(flat["mute"]) === 1;
			if ("fdr" in flat) rec.fader = parseDb(flat["fdr"]);
		} else {
			const v = oscValueString(m);
			if (v === undefined) return;
			switch (rest) {
				case "$name":
					rec.srcName = v;
					break;
				case "$col":
					rec.srcColor = toInt(v);
					break;
				case "$mute":
					rec.effMute = toInt(v);
					break;
				case "$fdr":
					rec.effFader = parseDb(v);
					break;
				case "name":
					rec.name = v;
					break;
				case "col":
					rec.color = toInt(v);
					break;
				case "mute":
					rec.mute = toInt(v) === 1;
					break;
				case "fdr":
					rec.fader = parseDb(v);
					break;
				default:
					// イベント購読で届く個別パラメータ (例: send/3/on)
					if (KEEP_PARAM.test(rest)) rec.params = {...rec.params, [rest]: v};
					else return;
			}
		}
		this.markDirty(rec);
	}

	private handleMeterPacket(msg: Buffer) {
		const parsed = parseMeterPacket(msg, METER_REPORT_ID, this.targets);
		if (!parsed) return;
		const now = Date.now();
		if (
			this.status.meter !== "ok" ||
			now - (this.status.meterLastRxAt ?? 0) > 500
		) {
			this.patchStatus({meter: "ok", meterLastRxAt: now});
		} else {
			this.status.meterLastRxAt = now;
		}
		for (const [t, v] of parsed) {
			this.pendingMeters[stripKey(t.kind, t.index)] = v;
		}
		if (!this.meterFlushTimer) {
			this.meterFlushTimer = setTimeout(() => {
				this.meterFlushTimer = null;
				const frame = this.pendingMeters;
				this.pendingMeters = {};
				this.emit("meters", frame);
			}, 33);
		}
	}

	private checkHealth() {
		const now = Date.now();
		const s = this.status;
		if (s.osc === "ok" && now - (s.oscLastRxAt ?? 0) > 3000) {
			this.patchStatus({osc: "waiting"});
		}
		if (s.meter === "ok" && now - (s.meterLastRxAt ?? 0) > 2000) {
			this.patchStatus({meter: "waiting"});
		}
		// 受信が途絶えたら最終受信時刻だけでも画面に送る
		this.emitStatus(true);
	}

	// ------------------------------------------------------------------
	// 状態管理
	// ------------------------------------------------------------------

	private getRecord(kind: StripKind, index: number): StripRecord {
		const key = stripKey(kind, index);
		let rec = this.strips.get(key);
		if (!rec) {
			rec = {
				kind,
				index,
				params: {},
				name: "",
				srcName: null,
				color: null,
				srcColor: null,
				mute: null,
				effMute: null,
				fader: null,
				effFader: null,
				updatedAt: 0,
				dumpLoaded: false,
				settings: null,
				lastSerialized: "",
			};
			this.strips.set(key, rec);
		}
		return rec;
	}

	private toState(r: StripRecord): StripState {
		return {
			kind: r.kind,
			index: r.index,
			name: r.srcName || r.name,
			color: r.srcColor ?? r.color,
			mute: r.mute,
			effMute: r.effMute,
			fader: r.fader,
			effFader: r.effFader,
			params: r.params,
			settings: r.settings && this.withSource(r.settings),
			dumpLoaded: r.dumpLoaded,
			updatedAt: r.updatedAt,
		};
	}

	private withSource(s: ChannelSettings): ChannelSettings {
		return applySourceInfo(
			s,
			s.source ? this.sources.get(sourceKey(s.source)) : undefined,
		);
	}

	/** 変化があったストリップだけを 50ms 単位でまとめて通知 */
	private markDirty(rec: StripRecord) {
		this.dirty.add(stripKey(rec.kind, rec.index));
		if (this.dirtyTimer) return;
		this.dirtyTimer = setTimeout(() => {
			this.dirtyTimer = null;
			const changed: StripState[] = [];
			for (const key of this.dirty) {
				const r = this.strips.get(key);
				if (!r) continue;
				const st = this.toState(r);
				const ser = JSON.stringify({...st, updatedAt: 0});
				if (ser === r.lastSerialized) continue;
				r.lastSerialized = ser;
				changed.push(st);
			}
			this.dirty.clear();
			if (changed.length > 0) this.emit("strips", changed);
		}, 50);
	}

	private patchStatus(patch: Partial<WingStatus>) {
		Object.assign(this.status, patch);
		this.emitStatus(false);
	}

	private emitStatus(force: boolean) {
		const s = this.getStatus();
		// 時刻だけの変化では送らない (checkHealth の 1 秒周期でまとめて送る)
		const json = JSON.stringify({...s, oscLastRxAt: 0, meterLastRxAt: 0});
		if (!force && json === this.lastStatusJson) return;
		this.lastStatusJson = json;
		this.emit("status", s);
	}

	private log(msg: string) {
		this.emit("log", msg);
	}
}

const toInt = (v: string | undefined): number | null => {
	if (v === undefined) return null;
	const n = Math.round(Number(v));
	return Number.isFinite(n) ? n : null;
};
