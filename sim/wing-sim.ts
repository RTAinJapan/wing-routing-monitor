/**
 * 開発用の簡易 WING シミュレータ。実機が無くても画面の確認ができるようにする。
 * 実装しているのはこのアプリが使う範囲だけ:
 *   - UDP 2222 "WING?" ディスカバリ
 *   - OSC (UDP 2223): `/?`, ノードダンプ `/<kind>/<n> ,s *`, 子一覧 (引数なし), 値の読み出し, `/*S` 購読
 *   - TCP 2222 channel 3 のメーター要求 → UDP でメーターパケット送信 (20Hz)
 *
 * 卓の状態は実機 WING (FW 2.0) のセンド一覧 (test/fixtures/wing-fw2/sends.txt) から作る (sim/wing-model.ts)。
 * 既定では FW 2.0 と同じく `$name` / `$col` に応答しない。
 *
 * 使い方:  npm run sim [-- --host 127.0.0.1 --osc-port 2223 --tcp-port 2222 --source-names]
 *   --source-names  `$name` / `$col` にも応答する (ソース連動名がある FW 相当)
 * アプリ側の WING アドレスに 127.0.0.1 を入れる。
 */
import dgram from "node:dgram";
import net from "node:net";
import {encodeOsc, decodeOsc, type OscOutArg} from "../src/wing/osc";
import type {StripKind} from "../src/shared/types";
import {
	COUNTS,
	buildConsole,
	childrenOf,
	dumpOf,
	leafOf,
	sourceChildrenOf,
	sourceLeafOf,
	stripKeyOf as key,
	type ConsoleOptions,
	type Strip,
} from "./wing-model";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? (args[i + 1] ?? def) : def;
};
const HOST = opt("host", "127.0.0.1");
const OSC_PORT = Number(opt("osc-port", "2223"));
const TCP_PORT = Number(opt("tcp-port", "2222"));
const options: ConsoleOptions = {sourceNames: args.includes("--source-names")};
const FIRMWARE = options.sourceNames ? "3.0.6-sim" : "2.0-sim";

const strips = buildConsole();
const get = (k: StripKind, i: number) => strips.get(key(k, i))!;

// ---------------------------------------------------------------------------
// OSC
// ---------------------------------------------------------------------------

const osc = dgram.createSocket("udp4");
let subscriber: {address: string; port: number; until: number} | null = null;

const reply = (to: dgram.RemoteInfo, address: string, a: OscOutArg[]) =>
	osc.send(encodeOsc(address, a), to.port, to.address);

osc.on("message", (msg, rinfo) => {
	const m = decodeOsc(msg);
	if (!m) return;
	if (m.address === "/?") {
		reply(rinfo, "/?", [
			{type: "s", value: `WING,${HOST},WING-SIM,ngc-full,SIM0001,${FIRMWARE}`},
		]);
		return;
	}
	if (m.address === "/*S") {
		subscriber = {
			address: rinfo.address,
			port: rinfo.port,
			until: Date.now() + 10000,
		};
		return;
	}
	if (m.address.startsWith("/io/in/")) {
		const children = m.args.length === 0 ? sourceChildrenOf(m.address) : null;
		if (children) {
			reply(
				rinfo,
				m.address,
				children.map((c) => ({type: "s", value: c})),
			);
			return;
		}
		const a = sourceLeafOf(strips, m.address);
		if (a) reply(rinfo, m.address, a);
		return;
	}
	const match = /^\/(ch|aux|bus|main|mtx)\/(\d+)(?:\/(.+))?$/.exec(m.address);
	if (!match) return;
	const s = strips.get(key(match[1] as StripKind, Number(match[2])));
	if (!s) return;
	if (!match[3]) {
		if (m.args[0] === "*") {
			reply(rinfo, m.address, [{type: "s", value: dumpOf(s)}]);
		} else if (m.args.length === 0) {
			// 引数なし = 子一覧 (`,ssss…`)
			reply(
				rinfo,
				m.address,
				childrenOf(s, options).map((c) => ({type: "s", value: c})),
			);
		}
		return;
	}
	// 無いパラメータ (FW 2.0 の $name など) には応答しない (実機と同じ)
	const a = leafOf(s, match[3], options);
	if (a) reply(rinfo, m.address, a);
});
osc.bind(OSC_PORT, HOST, () =>
	console.log(`[sim] OSC  udp://${HOST}:${OSC_PORT}`),
);

const pushEvent = (address: string, a: OscOutArg) => {
	if (!subscriber || subscriber.until < Date.now()) return;
	osc.send(encodeOsc(address, [a]), subscriber.port, subscriber.address);
};

// ---------------------------------------------------------------------------
// ディスカバリ (UDP 2222)
// ---------------------------------------------------------------------------

const disc = dgram.createSocket("udp4");
disc.on("message", (msg, rinfo) => {
	if (msg.toString() !== "WING?") return;
	disc.send(
		Buffer.from(`WING,${HOST},WING-SIM,ngc-full,SIM0001,${FIRMWARE}`),
		rinfo.port,
		rinfo.address,
	);
});
disc.bind(TCP_PORT, HOST);

// ---------------------------------------------------------------------------
// メーター (TCP 2222 channel 3 → UDP)
// ---------------------------------------------------------------------------

const TYPE_KIND: Record<number, StripKind> = {
	0xa0: "ch",
	0xa1: "aux",
	0xa2: "bus",
	0xa3: "main",
	0xa4: "mtx",
};

type MeterSub = {
	address: string;
	port: number;
	reportId: number;
	targets: Array<[StripKind, number]>;
	until: number;
};

const meterSubs = new Set<MeterSub>();

net
	.createServer((sock) => {
		const sub: MeterSub = {
			address: (sock.remoteAddress ?? "127.0.0.1").replace(/^::ffff:/, ""),
			port: 0,
			reportId: 0,
			targets: [],
			until: 0,
		};
		meterSubs.add(sub);
		let channel = -1;
		let esc = false;
		let pending: number[] = [];

		const consume = () => {
			// pending を channel 3 のトークン列として解釈
			let i = 0;
			while (i < pending.length) {
				const t = pending[i]!;
				if (t === 0xd3) {
					if (i + 3 > pending.length) break;
					sub.port = (pending[i + 1]! << 8) | pending[i + 2]!;
					i += 3;
				} else if (t === 0xd4) {
					if (i + 5 > pending.length) break;
					sub.reportId =
						((pending[i + 1]! << 24) |
							(pending[i + 2]! << 16) |
							(pending[i + 3]! << 8) |
							pending[i + 4]!) >>>
						0;
					sub.until = Date.now() + 5000;
					i += 5;
				} else if (t === 0xdc) {
					const end = pending.indexOf(0xde, i);
					if (end < 0) break;
					const targets: Array<[StripKind, number]> = [];
					let kind: StripKind | null = null;
					for (const b of pending.slice(i + 1, end)) {
						if (b >= 0xa0) kind = TYPE_KIND[b] ?? null;
						else if (kind) targets.push([kind, b + 1]);
					}
					sub.targets = targets;
					i = end + 1;
				} else {
					i++;
				}
			}
			pending = pending.slice(i);
		};

		sock.on("data", (data) => {
			for (const b of data) {
				if (b === 0xdf && !esc) {
					esc = true;
					continue;
				}
				let db = b;
				if (esc) {
					esc = false;
					if (b >= 0xd0 && b < 0xde) {
						channel = b - 0xd0;
						continue;
					}
					if (b === 0xde) db = 0xdf;
					else if (channel === 3) pending.push(0xdf);
				}
				if (channel === 3) pending.push(db);
			}
			consume();
		});
		sock.on("close", () => meterSubs.delete(sub));
		sock.on("error", () => meterSubs.delete(sub));
	})
	.listen(TCP_PORT, HOST, () =>
		console.log(`[sim] TCP  tcp://${HOST}:${TCP_PORT} (meters)`),
	);

// 信号生成
const t0 = Date.now();
const noise = (seed: number, t: number) =>
	Math.sin(t * 1.3 + seed) *
	Math.sin(t * 0.37 + seed * 2.1) *
	Math.sin(t * 3.1 + seed * 0.7);

const inputLevel = (s: Strip, t: number): number => {
	switch (s.signal) {
		case "speech": {
			// 喋っている / 黙っている を数秒単位で切り替え
			const talking = noise(s.index * 7.7, t * 0.25) > 0.05;
			return talking ? s.level + 8 * Math.abs(noise(s.index, t * 6)) : -70;
		}
		case "music":
			return s.level + 4 * noise(s.index * 3.3, t * 2);
		case "crowd":
			return s.level + 6 * Math.abs(noise(s.index * 5.1, t));
		default:
			return -128;
	}
};

const dbSum = (dbs: number[]) => {
	let p = 0;
	for (const d of dbs) if (d > -128) p += 10 ** (d / 10);
	return p > 0 ? 10 * Math.log10(p) : -128;
};

const clampDb = (d: number) => Math.max(-128, Math.min(10, d));

const computeLevels = () => {
	const t = (Date.now() - t0) / 1000;
	const levels = new Map<string, [number, number, number, number]>();
	const isMuted = (s: Strip) => s.mute === 1 || s.grpMute === 1;
	const contributions = new Map<string, number[]>();
	const add = (k: string, d: number) => {
		const arr = contributions.get(k) ?? [];
		arr.push(d);
		contributions.set(k, arr);
	};
	/** センド先 (send のキー) への寄与を足す */
	const addSends = (s: Strip, pre: number, post: number) => {
		for (const [k, sd] of Object.entries(s.send)) {
			if (!sd.on || sd.lvl <= -144 || (isMuted(s) && !sd.pon)) continue;
			const tapPre = sd.mode !== undefined ? sd.mode === "PRE" : sd.pre === 1;
			const dst = k.startsWith("MX")
				? key("mtx", Number(k.slice(2)))
				: key("bus", Number(k));
			add(dst, (tapPre ? pre : post) + sd.lvl);
		}
		s.main.forEach((m, mi) => {
			if (m.on && m.lvl > -144 && !isMuted(s)) {
				add(key("main", mi + 1), (m.pre ? pre : post) + m.lvl);
			}
		});
	};

	for (const kind of ["ch", "aux"] as StripKind[]) {
		for (let i = 1; i <= COUNTS[kind]; i++) {
			const s = get(kind, i);
			const inL = clampDb(inputLevel(s, t));
			const inR = s.signal === "music" ? clampDb(inL - 1.5) : inL;
			const post = isMuted(s) ? -128 : clampDb(Math.max(inL, inR) + s.fdr);
			levels.set(key(kind, i), [inL, inR, post, post]);
			addSends(s, Math.max(inL, inR), post);
		}
	}
	// bus → main / mtx の順に流す (bus → bus は自分より後ろの番号のバスにだけ反映する目安)
	for (const kind of ["bus", "main", "mtx"] as StripKind[]) {
		for (let i = 1; i <= COUNTS[kind]; i++) {
			const s = get(kind, i);
			const inp = clampDb(dbSum(contributions.get(key(kind, i)) ?? []));
			const out = isMuted(s) ? -128 : clampDb(inp + s.fdr);
			levels.set(key(kind, i), [inp, inp, out, out]);
			if (kind !== "mtx") addSends(s, inp, out);
		}
	}
	return levels;
};

const meterOut = dgram.createSocket("udp4");
setInterval(() => {
	if (meterSubs.size === 0) return;
	const levels = computeLevels();
	const now = Date.now();
	for (const sub of meterSubs) {
		if (!sub.port || sub.until < now || sub.targets.length === 0) continue;
		const buf = Buffer.alloc(4 + sub.targets.length * 16);
		buf.writeUInt32BE(sub.reportId, 0);
		sub.targets.forEach(([kind, idx], n) => {
			const v = levels.get(key(kind, idx)) ?? [-128, -128, -128, -128];
			const off = 4 + n * 16;
			v.forEach((d, j) => buf.writeInt16BE(Math.round(d * 256), off + j * 2));
		});
		meterOut.send(buf, sub.port, sub.address);
	}
}, 50);

// ---------------------------------------------------------------------------
// 状態をときどき変える (リアルタイム反映の確認用)
// ---------------------------------------------------------------------------

let tick = 0;
setInterval(() => {
	tick++;
	// CROWD (ch34) のフェーダーを上げ下げ
	const crowd = get("ch", 34);
	crowd.fdr = tick % 2 === 0 ? -144 : -1.2;
	pushEvent("/ch/34/fdr", {type: "f", value: crowd.fdr});
	// $fdr は DCA2 (-17.6) を足した値 (実機: fdr -1.2 → $fdr -18.8)
	pushEvent("/ch/34/$fdr", {
		type: "f",
		value: crowd.fdr <= -144 ? -144 : crowd.fdr + crowd.dca,
	});
	// HS A3 (ch3) のミュートを切り替え
	const a3 = get("ch", 3);
	a3.mute = tick % 3 === 0 ? 1 : 0;
	pushEvent("/ch/3/mute", {type: "i", value: a3.mute});
	pushEvent("/ch/3/$mute", {type: "i", value: a3.mute});
	// GAME B2 (ch30) → HS B2 (bus14) のセンドレベルを揺らす
	const g = get("ch", 30).send["14"]!;
	g.lvl = tick % 4 < 2 ? -20.5 : -8;
	pushEvent("/ch/30/send/14/lvl", {type: "f", value: g.lvl});
}, 4000);

console.log(
	`[sim] WING シミュレータ起動 (FW ${FIRMWARE}, $name/$col ${options.sourceNames ? "あり" : "なし"})。アプリの接続先に`,
	HOST,
	"を指定してください",
);
