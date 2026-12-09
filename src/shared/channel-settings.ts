/**
 * チャンネルの入力まわりの設定 (ゲイン・トリム・フィルタ・ゲート・EQ・コンプなど) を
 * 一覧で確かめるための処理。「チャンネル設定」ビューで使う。
 *
 * 取り方 (docs/wing-protocol.md):
 *   - ゲイン / ファンタム: チャンネルではなく入力ソース側 `/io/in/<grp>/<in>/{g,vph}`。
 *     どのソースかはチャンネルのダンプの `in.conn.grp` / `in.conn.in`
 *   - それ以外: チャンネルのノードダンプ (`in.set.trim`, `flt.lc`, `gate.on`, `eq.on`, `dyn.on` …)
 */

export type ChannelSource = {grp: string; in: number};

export type ChannelSettings = {
	/** 入力ソース (例 A / 1 = AES50 A の 1 番)。未接続 (OFF) なら null */
	source: ChannelSource | null;
	/** ソースのゲイン dB。読めていなければ null */
	gain: number | null;
	/** ソースのファンタム電源 (+48V)。読めていなければ null */
	phantom: boolean | null;
	/** チャンネルのトリム dB */
	trim: number | null;
	/** 位相反転 */
	invert: boolean;
	lowCut: {on: boolean; freq: string};
	highCut: {on: boolean; freq: string};
	gate: {on: boolean; thr: number | null};
	/** EQ。adjusted = ゲインが 0 でないバンドの数 */
	eq: {on: boolean; adjusted: number};
	dyn: {on: boolean; thr: number | null; ratio: string; gain: number | null};
	/** ON になっているインサート (例 "PRE FX1") */
	inserts: string[];
	pan: string;
};

const num = (v: string | undefined): number | null => {
	if (v === undefined || v === "") return null;
	if (v === "-oo") return -144;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};
const on = (v: string | undefined) => v === "1";

const EQ_BANDS = ["lg", "1g", "2g", "3g", "4g", "hg"];

/** チャンネル (ch / aux) のノードダンプ (parseNodeDump の結果) から設定を取り出す */
export const extractChannelSettings = (
	flat: Record<string, string>,
): ChannelSettings => {
	const grp = flat["in/conn/grp"];
	const inNo = num(flat["in/conn/in"]);
	const inserts: string[] = [];
	if (on(flat["preins/on"])) inserts.push(`PRE ${flat["preins/ins"] ?? "?"}`);
	if (on(flat["postins/on"]))
		inserts.push(`POST ${flat["postins/ins"] ?? "?"}`);
	return {
		source: grp && grp !== "OFF" && inNo !== null ? {grp, in: inNo} : null,
		gain: null,
		phantom: null,
		trim: num(flat["in/set/trim"]),
		invert: on(flat["in/set/inv"]),
		lowCut: {on: on(flat["flt/lc"]), freq: flat["flt/lcf"] ?? ""},
		highCut: {on: on(flat["flt/hc"]), freq: flat["flt/hcf"] ?? ""},
		gate: {on: on(flat["gate/on"]), thr: num(flat["gate/thr"])},
		eq: {
			on: on(flat["eq/on"]),
			adjusted: EQ_BANDS.filter((b) => {
				const g = num(flat[`eq/${b}`]);
				return g !== null && g !== 0;
			}).length,
		},
		dyn: {
			on: on(flat["dyn/on"]),
			thr: num(flat["dyn/thr"]),
			ratio: flat["dyn/ratio"] ?? "",
			gain: num(flat["dyn/gain"]),
		},
		inserts,
		pan: flat["pan"] ?? "",
	};
};

/** ソースのゲイン / ファンタムを読むアドレス。未接続なら空 */
export const sourceAddresses = (src: ChannelSource | null): string[] =>
	src
		? [`/io/in/${src.grp}/${src.in}/g`, `/io/in/${src.grp}/${src.in}/vph`]
		: [];

const SOURCE_ADDR = /^\/io\/in\/([^/]+)\/(\d+)\/(g|vph)$/;

/** `/io/in/<grp>/<in>/{g,vph}` の応答を解釈する。対象外なら null */
export const parseSourceReply = (
	address: string,
	value: string,
): {key: string; field: "gain" | "phantom"; value: number | boolean} | null => {
	const m = SOURCE_ADDR.exec(address);
	if (!m) return null;
	const key = `${m[1]}:${m[2]}`;
	if (m[3] === "vph")
		return {key, field: "phantom", value: Number(value) !== 0};
	const db = num(value);
	return db === null ? null : {key, field: "gain", value: db};
};

export const sourceKey = (src: ChannelSource) => `${src.grp}:${src.in}`;

// ---------------------------------------------------------------------------
// 系統ごとの比較
// ---------------------------------------------------------------------------

/**
 * 名前から「系統」を作る。末尾の「(英字 1 文字) + 番号」を取り除く。
 * 例: "HS A1" → "HS"、"REMOTE MIC B5" → "REMOTE MIC"、"GAME A2" → "GAME"、"MUSIC" → "MUSIC"
 */
export const nameFamily = (name: string): string => {
	const base = name.replace(/\s*[A-Za-z]?\d+$/, "").trim();
	return base || name.trim();
};

/**
 * 値の一覧のうち、多数派と違うものに true を付ける。
 * 多数派 = 最も多い値で、かつその値の数が比べる値の数より多いとき。
 * 同数で割れているとき (どれが正しいか分からない) や、値が 1 つしか無いときは何も付けない。
 * null (読めていない値) は比べない。
 */
export const markOutliers = (
	values: Array<string | null>,
): {outlier: boolean[]; majority: string | null} => {
	const counts = new Map<string, number>();
	for (const v of values)
		if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
	let best: string | null = null;
	let bestCount = 0;
	let tie = false;
	for (const [v, c] of counts) {
		if (c > bestCount) {
			best = v;
			bestCount = c;
			tie = false;
		} else if (c === bestCount) {
			tie = true;
		}
	}
	if (best === null || tie || counts.size < 2) {
		return {outlier: values.map(() => false), majority: null};
	}
	return {
		outlier: values.map((v) => v !== null && v !== best),
		majority: best,
	};
};

const fmtDb = (v: number | null) =>
	v === null ? null : v <= -144 ? "-∞" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
const onOff = (b: boolean) => (b ? "ON" : "OFF");

/** 比べる項目。value は表示する文字列で、同じ文字列なら同じ設定とみなす */
export type SettingField = {
	id: string;
	label: string;
	/** 表示 (比べる) 値。読めていなければ null */
	value: (s: ChannelSettings) => string | null;
	help: string;
};

export const SETTING_FIELDS: SettingField[] = [
	{
		id: "gain",
		label: "ゲイン",
		value: (s) => fmtDb(s.gain),
		help: "入力ソース (ステージボックス等) のヘッドアンプゲイン",
	},
	{
		id: "phantom",
		label: "+48V",
		value: (s) => (s.phantom === null ? null : onOff(s.phantom)),
		help: "入力ソースのファンタム電源",
	},
	{
		id: "trim",
		label: "トリム",
		value: (s) => fmtDb(s.trim),
		help: "チャンネルのトリム (デジタルゲイン)",
	},
	{
		id: "invert",
		label: "位相",
		value: (s) => (s.invert ? "反転" : "正"),
		help: "位相反転",
	},
	{
		id: "lowCut",
		label: "ローカット",
		value: (s) => (s.lowCut.on ? s.lowCut.freq || "ON" : "OFF"),
		help: "ローカットフィルタ (Hz)",
	},
	{
		id: "highCut",
		label: "ハイカット",
		value: (s) => (s.highCut.on ? s.highCut.freq || "ON" : "OFF"),
		help: "ハイカットフィルタ (Hz)",
	},
	{
		id: "gate",
		label: "ゲート",
		value: (s) =>
			s.gate.on
				? `ON ${s.gate.thr === null ? "" : s.gate.thr.toFixed(1)}`.trim()
				: "OFF",
		help: "ゲート (ON のときはスレッショルド dB)",
	},
	{
		id: "eq",
		label: "EQ",
		value: (s) =>
			s.eq.on
				? s.eq.adjusted > 0
					? `ON (${s.eq.adjusted} バンド)`
					: "ON (フラット)"
				: "OFF",
		help: "EQ (ゲインを動かしているバンドの数)",
	},
	{
		id: "dyn",
		label: "コンプ",
		value: (s) =>
			s.dyn.on
				? `ON ${s.dyn.thr === null ? "" : s.dyn.thr.toFixed(1)} / ${s.dyn.ratio}`
				: "OFF",
		help: "ダイナミクス (ON のときはスレッショルド dB / レシオ)",
	},
	{
		id: "inserts",
		label: "インサート",
		value: (s) => (s.inserts.length ? s.inserts.join(", ") : "なし"),
		help: "ON になっているインサート",
	},
];
