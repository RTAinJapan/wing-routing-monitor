/**
 * シミュレータ (wing-sim.ts) の卓の状態と、OSC 応答の中身 (ノードダンプ・子一覧・値) を作る。
 * 通信には依存しないので、テストからも読み込める。
 *
 * 状態は実機 WING (FW 2.0) で取ったセンド一覧 (test/fixtures/wing-fw2/sends.txt) から組み立てる。
 * 構成も実機に合わせてある:
 *   - ch / aux の send は 1〜16 のみ (MATRIX 宛て無し)
 *   - bus の send は BUS1〜8 と MX1〜8、main の send は MX1〜8
 *   - FW 2.0 には `$name` / `$col` が無い (sourceNames: false のとき応答しない)
 */
import fs from "node:fs";
import path from "node:path";
import type {OscOutArg} from "../src/wing/osc";
import type {StripKind} from "../src/shared/types";

// ---------------------------------------------------------------------------
// 実機のセンド一覧 (fixture) の読み込み
// ---------------------------------------------------------------------------

export type FixtureSend = {
	kind: "bus" | "main" | "mtx";
	index: number;
	name: string;
	lvl: number;
	tap: "PRE" | "POST" | null;
};

export type FixtureStrip = {
	kind: StripKind;
	index: number;
	name: string;
	mute: number;
	effMute: number;
	fdr: number;
	busmode: "PRE" | "POST" | null;
	sends: FixtureSend[];
};

const parseDbText = (s: string) => (s === "-oo" ? -144 : Number(s));

const LINE =
	/^(ch|aux|bus|main|mtx)(\d+)\s+(.*?)\s*mute=(\d) \$mute=(\d) fdr=(\S+)(?: busmode=(PRE|POST))? -> (.*)$/;
const DEST =
	/(bus|main|mtx)(\d+)\((.*?)\)@(-oo|[-+]?\d+(?:\.\d+)?)(?: (PRE|POST))?/g;

/** sends.txt の書式 (`ch1 HS A1 mute=0 $mute=0 fdr=0.0 -> bus1(A (LEFT))@0.0 POST, ...`) を読む */
export const parseSendList = (text: string): FixtureStrip[] => {
	const out: FixtureStrip[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trimEnd();
		if (line === "" || line.startsWith("#")) continue;
		const m = LINE.exec(line);
		if (!m) throw new Error(`センド一覧の書式が違います: ${line}`);
		const sends: FixtureSend[] = [];
		for (const d of m[8]!.matchAll(DEST)) {
			sends.push({
				kind: d[1] as FixtureSend["kind"],
				index: Number(d[2]),
				name: d[3]!,
				lvl: parseDbText(d[4]!),
				tap: (d[5] as FixtureSend["tap"]) ?? null,
			});
		}
		out.push({
			kind: m[1] as StripKind,
			index: Number(m[2]),
			name: m[3]!,
			mute: Number(m[4]),
			effMute: Number(m[5]),
			fdr: parseDbText(m[6]!),
			busmode: (m[7] as FixtureStrip["busmode"]) ?? null,
			sends,
		});
	}
	return out;
};

export const FW2_FIXTURE_DIR = path.join(
	__dirname,
	"../test/fixtures/wing-fw2",
);

export const loadFw2SendList = (): FixtureStrip[] =>
	parseSendList(
		fs.readFileSync(path.join(FW2_FIXTURE_DIR, "sends.txt"), "utf8"),
	);

// ---------------------------------------------------------------------------
// 卓の状態
// ---------------------------------------------------------------------------

export type Send = {
	on: number;
	lvl: number;
	/** ch / aux のセンドのみ */
	mode?: string;
	pon?: number;
	/** bus / main のセンドと main 送り */
	pre?: number;
};

export type Strip = {
	kind: StripKind;
	index: number;
	name: string;
	col: number;
	mute: number;
	fdr: number;
	grpMute: number; // ミュートグループ由来のミュート ($mute に反映)
	/** 所属する DCA のフェーダー dB ($fdr = fdr + dca)。DCA に入っていなければ 0 */
	dca: number;
	busmode: "PRE" | "POST";
	main: Send[]; // 1..4 (ch / aux / bus)
	send: Record<string, Send>; // ch/aux: "1".."16"、bus: "1".."8","MX1".."MX8"、main: "MX1".."MX8"
	/** ch / aux の入力まわりの設定 (チャンネル設定ビュー確認用) */
	proc?: Proc;
	/** シミュレーション用の信号の性質 */
	signal: "speech" | "music" | "crowd" | "none";
	level: number; // 入力の基準レベル dBFS
};

/** ch / aux の入力まわりの設定と、つながっている入力ソースのゲイン / ファンタム */
export type Proc = {
	grp: string;
	in: number;
	gain: number;
	vph: number;
	/** ソースの極性反転 (`pol`)。実機では HS / MIC の全ソースが 1 */
	pol: number;
	/** ソースのモード (`M` / `ST`) */
	mode: "M" | "ST";
	trim: number;
	inv: number;
	lc: number;
	lcf: string;
	hc: number;
	hcf: string;
	gate: number;
	gateThr: number;
	eq: number;
	/** ゲインを動かしている EQ バンド (例 {"1g": -1.1}) */
	eqGains: Record<string, number>;
	dyn: number;
	dynThr: number;
	dynRatio: string;
	dynGain: number;
};

const PROC_OFF: Omit<Proc, "grp" | "in"> = {
	gain: 0,
	vph: 0,
	pol: 0,
	mode: "M",
	trim: 0,
	inv: 0,
	lc: 0,
	lcf: "100.2",
	hc: 0,
	hcf: "8k01",
	gate: 0,
	gateThr: -53.5,
	eq: 0,
	eqGains: {},
	dyn: 0,
	dynThr: -27.5,
	dynRatio: "2.0",
	dynGain: 6,
};

/**
 * 系統ごとの基本設定。HS は実機 ch1 (HS A1) のダンプと同じ値
 * (ローカット 100.2 / ハイカット 8k01 / ゲート -53.5 / EQ 1 バンド / コンプ -27.5, 2.0)
 */
const procFor = (kind: StripKind, index: number, name: string): Proc => {
	// 実機の割り当て: HS / MIC の A 卓 (ch1〜6) は AES50 A 1〜6、B 卓 (ch13〜18) は B 1〜6
	const src =
		kind === "aux"
			? {grp: "AUX", in: index}
			: index >= 13 && index <= 18
				? {grp: "B", in: index - 12}
				: index <= 32
					? {grp: "A", in: index}
					: {grp: "LCL", in: index - 32};
	if (name.startsWith("HS ")) {
		return {
			...PROC_OFF,
			...src,
			gain: 32,
			vph: 1,
			pol: 1,
			lc: 1,
			hc: 1,
			gate: 1,
			eq: 1,
			eqGains: {"1g": -1.1},
			dyn: 1,
		};
	}
	if (name.startsWith("MIC ")) {
		return {...PROC_OFF, ...src, gain: 38, pol: 1, lc: 1, eq: 1, dyn: 1};
	}
	// 実機の割り当て (2026-12-10): ゲイン / +48V を持たないカード (CRD) や AUX のソース
	// GAME A1〜A4 = A 9/10〜15/16、GAME B1〜B4 = B 9/10〜15/16 (ステレオ。実機の A9 は g=8.0)
	if (name.startsWith("GAME ")) {
		const n = (index - 25) % 4;
		const grp = index <= 28 ? "A" : "B";
		return {...PROC_OFF, grp, in: 9 + n * 2, mode: "ST", gain: 8};
	}
	// CROWD = LCL 3/4 (ステレオ。実機は g=15.0、+48V ON)
	if (name === "CROWD") {
		return {...PROC_OFF, grp: "LCL", in: 3, mode: "ST", gain: 15, vph: 1};
	}
	if (name.startsWith("REMOTE MIC ")) {
		// REMOTE MIC A1〜A6 (ch7〜12) → CRD 17〜22、B1〜B6 (ch19〜24) → CRD 23〜28
		return {...PROC_OFF, grp: "CRD", in: index <= 12 ? index + 10 : index + 4};
	}
	if (name === "MAIN OBS") return {...PROC_OFF, grp: "CRD", in: 29, mode: "ST"};
	if (name === "MUSIC") return {...PROC_OFF, grp: "CRD", in: 31, mode: "ST"};
	if (name === "TEST") return {...PROC_OFF, grp: "AUX", in: 7, mode: "ST"};
	// REMOTE A1〜B4 (aux1〜8) ← CRD 1〜16 (ステレオ)
	if (kind === "aux") {
		return {...PROC_OFF, grp: "CRD", in: index * 2 - 1, mode: "ST"};
	}
	return {...PROC_OFF, ...src};
};

/**
 * 現場の調整で少しずつずれていった状態を再現するための差分 (チャンネル設定ビューの確認用)。
 * 実機データには無い、シミュレータだけの値
 */
const PROC_DRIFT: Record<string, Partial<Proc>> = {
	"ch:2": {vph: 0}, // HS A2: +48V が切れている
	"ch:3": {trim: 6}, // HS A3: トリムで持ち上げている
	"ch:14": {eq: 0}, // HS B2: EQ が OFF
	"ch:16": {gate: 0, gain: 44}, // HS B4: ゲート OFF・ゲインが高い
	"ch:18": {lc: 0}, // MIC B6: ローカットが OFF
	"ch:26": {trim: -4}, // GAME A2: トリムで下げている
};

export const COUNTS: Record<StripKind, number> = {
	ch: 40,
	aux: 8,
	bus: 16,
	main: 4,
	mtx: 8,
};

export type ConsoleOptions = {
	/** `$name` / `$col` に応答するか (FW 3 系相当)。既定 false = FW 2.0 と同じ */
	sourceNames: boolean;
};

export const stripKeyOf = (k: StripKind, i: number) => `${k}:${i}`;

const range = (from: number, to: number) =>
	Array.from({length: to - from + 1}, (_, i) => from + i);

/** 名前から色番号 (1..12) を決める (見た目用。実機の色は ch1 / bus9 = 3、main1 = 11) */
const colorOf = (kind: StripKind, name: string): number => {
	if (kind === "main") return 11;
	if (/TALKBACK/.test(name)) return 8;
	if (/MUSIC|CROWD|OBS|TEST/.test(name)) return 10;
	if (/GAME A|Feed A/.test(name)) return 4;
	if (/GAME B|Feed B/.test(name)) return 6;
	if (/(^| )A\d*$|A \(|Mics A|REMOTE A/.test(name)) return 3;
	if (/(^| )B\d*$|B \(|Mics B|REMOTE B/.test(name)) return 5;
	return 1;
};

const signalOf = (s: Strip): Pick<Strip, "signal" | "level"> => {
	if (s.kind !== "ch" && s.kind !== "aux") return {signal: "none", level: -90};
	if (/CROWD/.test(s.name)) return {signal: "crowd", level: -36};
	if (/GAME|MUSIC|OBS|TEST|REMOTE [AB]\d/.test(s.name))
		return {signal: "music", level: -18};
	if (/HS|MIC|TALKBACK/.test(s.name)) return {signal: "speech", level: -24};
	return {signal: "none", level: -90};
};

/** 実機のセンド一覧から卓の状態を作る */
export const buildConsole = (
	fixture: FixtureStrip[] = loadFw2SendList(),
): Map<string, Strip> => {
	const strips = new Map<string, Strip>();
	for (const kind of Object.keys(COUNTS) as StripKind[]) {
		for (const index of range(1, COUNTS[kind])) {
			const s: Strip = {
				kind,
				index,
				name: "",
				col: 1,
				mute: 0,
				fdr: 0,
				grpMute: 0,
				dca: 0,
				busmode: "POST",
				main: [],
				send: {},
				signal: "none",
				level: -90,
			};
			if (kind === "ch" || kind === "aux" || kind === "bus") {
				s.main = range(1, 4).map(() => ({on: 0, lvl: 0, pre: 0}));
			}
			if (kind === "ch" || kind === "aux") {
				for (const b of range(1, 16)) {
					s.send[String(b)] = {on: 0, lvl: -144, pon: 0, mode: "POST"};
				}
			} else if (kind === "bus") {
				for (const b of range(1, 8))
					s.send[String(b)] = {on: 0, lvl: -144, pre: 0};
			}
			if (kind === "bus" || kind === "main") {
				for (const x of range(1, 8))
					s.send[`MX${x}`] = {on: 0, lvl: -144, pre: 0};
			}
			strips.set(stripKeyOf(kind, index), s);
		}
	}

	for (const f of fixture) {
		const s = strips.get(stripKeyOf(f.kind, f.index));
		if (!s) continue;
		s.name = f.name;
		if (f.kind === "ch" || f.kind === "aux") {
			s.proc = {
				...procFor(f.kind, f.index, f.name),
				...PROC_DRIFT[stripKeyOf(f.kind, f.index)],
			};
		}
		s.mute = f.mute;
		s.fdr = f.fdr;
		// 実機: CROWD は DCA2 (tags=#D2、DCA2 fdr -17.6) に入っている
		if (f.name === "CROWD") s.dca = -17.6;
		if (f.busmode) s.busmode = f.busmode;
		for (const d of f.sends) {
			if (d.kind === "main") {
				const m = s.main[d.index - 1];
				if (m) Object.assign(m, {on: 1, lvl: d.lvl});
			} else {
				const k = d.kind === "mtx" ? `MX${d.index}` : String(d.index);
				const sd = s.send[k];
				if (!sd) continue; // この構成には無い経路
				sd.on = 1;
				sd.lvl = d.lvl;
				if (d.tap && sd.mode !== undefined) sd.mode = d.tap;
			}
		}
	}

	// ch / aux → バスのタップ: 送っていない分もバス側の busmode に合わせる (実機ダンプと同じ)
	for (const s of strips.values()) {
		s.col = s.name ? colorOf(s.kind, s.name) : 1;
		Object.assign(s, signalOf(s));
		if (s.kind !== "ch" && s.kind !== "aux") continue;
		for (const b of range(1, 16)) {
			const sd = s.send[String(b)]!;
			if (!sd.on) sd.mode = strips.get(stripKeyOf("bus", b))!.busmode;
		}
	}
	return strips;
};

// ---------------------------------------------------------------------------
// OSC 応答の中身
// ---------------------------------------------------------------------------

export const fmtDb = (v: number) => (v <= -144 ? "-oo" : v.toFixed(1));

/** 空白・カンマ・クォートを含む名前は '...' で囲む (実機: name='HS A1', name=STREAM, name=) */
const quoteName = (name: string) => (/[\s,']/.test(name) ? `'${name}'` : name);

const mainPart = (s: Strip) =>
	s.main
		.map(
			(m, i) =>
				`${i === 0 ? ".main.1." : `.${i + 1}.`}on=${m.on},lvl=${fmtDb(m.lvl)},pre=${m.pre ?? 0}`,
		)
		.join(",");

const sendPart = (s: Strip, lead: string) =>
	Object.entries(s.send)
		.map(([k, sd], i) => {
			const fields =
				sd.mode !== undefined
					? `on=${sd.on},lvl=${fmtDb(sd.lvl)},pon=${sd.pon ?? 0},ind=0,mode=${sd.mode},plink=0,pan=0,wid=100`
					: `on=${sd.on},lvl=${fmtDb(sd.lvl)},pre=${sd.pre ?? 0}`;
			return `${i === 0 ? `${lead}send.` : "."}${k}.${fields}`;
		})
		.join(",");

/** `/<kind>/<n> ,s "*"` の応答。実機 FW 2.0 のダンプと同じ並び・階層にしてある */
export const dumpOf = (s: Strip): string => {
	const head = `col=${s.col},name=${quoteName(s.name)},icon=0,led=1`;
	const mf = `mute=${s.mute},fdr=${fmtDb(s.fdr)},pan=0,wid=100`;
	const parts: string[] = [];
	switch (s.kind) {
		case "ch":
		case "aux": {
			const p = s.proc ?? procFor(s.kind, s.index, s.name);
			const band = (b: string) => (p.eqGains[b] ?? 0).toFixed(1);
			parts.push(
				`in.set.srcauto=0,altsrc=0,inv=${p.inv},trim=${p.trim.toFixed(1)},bal=0.0,dlymode=M,dly=0.0,dlyon=0`,
				`.conn.grp=${p.grp},in=${p.in},altgrp=OFF,altin=1`,
				`..flt.lc=${p.lc},lcf=${p.lcf},hc=${p.hc},hcf=${p.hcf},tf=0,mdl=TILT,tilt=0.00`,
				`.clink=0,${head},${mf},solosafe=0,mon=A,proc=GEDI,ptap=PFL`,
				"peq.on=0,1g=0.0,1f=100,1q=1.00",
				`.gate.on=${p.gate},mdl=GATE,thr=${p.gateThr.toFixed(1)},range=40.0,ratio='1:3'`,
				`.eq.on=${p.eq},mdl=STD,mix=100,lg=${band("lg")},lf=80.2,1g=${band("1g")},1f=173.2,2g=${band("2g")},2f=268.6,3g=${band("3g")},3f=1k13,4g=${band("4g")},4f=4k02,hg=${band("hg")},hf=12k00`,
				`.dyn.on=${p.dyn},mdl=COMP,mix=100,gain=${p.dynGain.toFixed(1)},thr=${p.dynThr.toFixed(1)},ratio=${p.dynRatio}`,
				".preins.on=0,ins=NONE",
				mainPart(s),
				sendPart(s, ".."),
				"..postins.on=0,mode=FX,ins=NONE,w=0.0",
				".tags=",
			);
			break;
		}
		case "bus":
			parts.push(
				"in.set.inv=0,trim=0.0,bal=0.0",
				`..${head},busmono=0,${mf},mon=A,busmode=${s.busmode}`,
				"eq.on=0,mdl=STD,mix=100",
				".dyn.on=0,mdl=COMP,ratio=3.0",
				".preins.on=0,ins=NONE",
				mainPart(s),
				sendPart(s, ".."),
				"..postins.on=0,ins=NONE",
				".tags=",
			);
			break;
		case "main":
			parts.push(
				"in.set.inv=0,trim=0.0,bal=0.0",
				`..${head},busmono=0,${mf},mon=A`,
				"eq.on=0,mdl=STD,mix=100",
				".dyn.on=0,mdl=COMP,ratio=100",
				".preins.on=0,ins=NONE",
				sendPart(s, "."),
				"..postins.on=0,ins=NONE",
				".dly.on=0,m=0.1",
				".tags=",
			);
			break;
		case "mtx":
			parts.push("in.set.inv=0,trim=0.0,bal=0.0", `..${head},${mf}`, ".tags=");
			break;
	}
	return parts.join(",") + ",";
};

/**
 * 入力ソースのゲイン / ファンタム `/io/in/<grp>/<in>/{g,vph}`。
 * そのソースにつながっているチャンネルの proc から返す。無ければ null (応答しない)
 */
/** ゲイン / ファンタムを持つソースのグループ (実機 FW 2.0: LCL と AES50) */
const HAS_HEADAMP = new Set(["LCL", "A", "B", "C"]);

/**
 * ソースのノードを引数なしで読んだときの子一覧 (実機 FW 2.0 の `/io/in/<grp>/1` と同じ)。
 * ソースのアドレスでなければ null
 */
export const sourceChildrenOf = (address: string): string[] | null => {
	const m = /^\/io\/in\/([^/]+)\/(\d+)$/.exec(address);
	if (!m) return null;
	const grp = m[1]!;
	if (HAS_HEADAMP.has(grp)) {
		return "mode g vph mute pol col name icon tags $ha rmt $ract $rdest rcvc $mute".split(
			" ",
		);
	}
	if (grp === "OSC") return "mode mute col name icon tags $mute osc".split(" ");
	if (grp === "USR")
		return "mode mute pol col name icon tags $mute user".split(" ");
	return "mode mute pol col name icon tags $mute".split(" ");
};

export const sourceLeafOf = (
	strips: Map<string, Strip>,
	address: string,
): OscOutArg[] | null => {
	const m = /^\/io\/in\/([^/]+)\/(\d+)\/(g|vph|pol|mode)$/.exec(address);
	if (!m) return null;
	for (const s of strips.values()) {
		const p = s.proc;
		if (!p || p.grp !== m[1] || p.in !== Number(m[2])) continue;
		// 持っていない値には応答しない (実機と同じ。エラーも返らない)
		if ((m[3] === "g" || m[3] === "vph") && !HAS_HEADAMP.has(p.grp))
			return null;
		if (m[3] === "pol" && p.grp === "OSC") return null;
		if (m[3] === "mode") return [{type: "s", value: p.mode}];
		if (m[3] === "pol") {
			return [
				{type: "s", value: String(p.pol)},
				{type: "f", value: p.pol},
				{type: "i", value: p.pol},
			];
		}
		if (m[3] === "g") {
			return [
				{type: "s", value: p.gain.toFixed(1)},
				{type: "f", value: 0.5},
				{type: "f", value: p.gain},
			];
		}
		return [
			{type: "s", value: String(p.vph)},
			{type: "f", value: p.vph},
			{type: "i", value: p.vph},
		];
	}
	return null;
};

/** ノードを引数なしで読んだときの子一覧 (ch は実機 FW 2.0 の `/ch/1` と同じ) */
export const childrenOf = (s: Strip, opts: ConsoleOptions): string[] => {
	const src = opts.sourceNames ? ["$name", "$col"] : [];
	switch (s.kind) {
		case "ch":
		case "aux":
			return [
				..."in flt clink col name icon led mute fdr pan wid $solo $sololed solosafe mon proc ptap $presolo peq gate gatesc eq dyn dynxo dynsc preins main send postins tags $fdr $mute $muteovr".split(
					" ",
				),
				...src,
			];
		case "bus":
			return "in col name icon led busmono mute fdr pan wid mon busmode eq dyn dynxo dynsc preins main send postins tags $fdr $mute $muteovr".split(
				" ",
			);
		case "main":
			return "in col name icon led busmono mute fdr pan wid mon eq dyn dynxo dynsc preins send postins dly tags $fdr $mute $muteovr".split(
				" ",
			);
		case "mtx":
			return "in col name icon led mute fdr pan wid tags $fdr $mute $muteovr".split(
				" ",
			);
	}
};

/** 値の読み出し (`/ch/1/name` など) の応答。この卓に無いパラメータは null (= 無応答) */
/** `main/<m>/<on|lvl|pre>` と `send/<x>/<on|lvl|mode|pon|pre>` の個別読み出し */
const routeLeafOf = (s: Strip, leaf: string): OscOutArg[] | null => {
	const m = /^(main|send)\/(\w+)\/(on|lvl|mode|pon|pre)$/.exec(leaf);
	if (!m) return null;
	const send = m[1] === "main" ? s.main[Number(m[2]) - 1] : s.send[m[2]!];
	if (!send) return null;
	const field = m[3] as keyof Send;
	const v = send[field];
	if (v === undefined) return null;
	if (field === "lvl") {
		return [
			{type: "s", value: fmtDb(send.lvl)},
			{type: "f", value: 0.5},
			{type: "f", value: send.lvl},
		];
	}
	if (field === "mode") return [{type: "s", value: String(v)}];
	return [
		{type: "s", value: String(v)},
		{type: "f", value: Number(v)},
		{type: "i", value: Number(v)},
	];
};

export const leafOf = (
	s: Strip,
	leaf: string,
	opts: ConsoleOptions,
): OscOutArg[] | null => {
	switch (leaf) {
		case "$mute": {
			const v = s.mute || s.grpMute ? 1 : 0;
			return [
				{type: "s", value: String(v)},
				{type: "f", value: v * 0.5},
				{type: "i", value: v},
			];
		}
		case "fdr":
			return [
				{type: "s", value: fmtDb(s.fdr)},
				{type: "f", value: 0.5},
				{type: "f", value: s.fdr},
			];
		case "$fdr": {
			// DCA を反映した実効値 (実機: CROWD fdr -1.2 + DCA2 -17.6 = $fdr -18.8)
			const eff = s.fdr <= -144 ? -144 : Math.max(-144, s.fdr + s.dca);
			return [
				{type: "s", value: fmtDb(eff)},
				{type: "f", value: 0.5},
				{type: "f", value: eff},
			];
		}
		case "$muteovr":
			return [
				{type: "s", value: "0"},
				{type: "f", value: 0},
				{type: "i", value: 0},
			];
		case "$name":
			if (!opts.sourceNames || (s.kind !== "ch" && s.kind !== "aux")) {
				return null;
			}
			return [{type: "s", value: s.name}];
		case "name":
			return [{type: "s", value: s.name}];
		case "$col":
			if (!opts.sourceNames || (s.kind !== "ch" && s.kind !== "aux")) {
				return null;
			}
			return [
				{type: "s", value: String(s.col)},
				{type: "f", value: 0},
				{type: "i", value: s.col},
			];
		case "col":
			return [
				{type: "s", value: String(s.col)},
				{type: "f", value: 0},
				{type: "i", value: s.col},
			];
		case "mute":
			return [
				{type: "s", value: String(s.mute)},
				{type: "f", value: s.mute},
				{type: "i", value: s.mute},
			];
	}
	return routeLeafOf(s, leaf);
};
