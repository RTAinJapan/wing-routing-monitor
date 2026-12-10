/**
 * チャンネルの入力まわりの設定 (ゲイン・トリム・フィルタ・ゲート・EQ・コンプなど) を
 * 一覧で確かめるための処理。「チャンネル設定」ビューで使う。
 *
 * 取り方 (docs/wing-protocol.md):
 *   - ゲイン / ファンタム / 極性 / モノ・ステレオ: チャンネルではなく入力ソース側
 *     `/io/in/<grp>/<in>/{g,vph,pol,mode}`。どのソースかはチャンネルのダンプの `in.conn.grp` / `in.conn.in`
 *   - 極性はソースの `pol` とチャンネルの `in.set.inv` の 2 か所にあり、実際の極性は両者の XOR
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
	/** ソースの極性反転 (`pol`。卓では「P」「POL」)。読めていなければ null */
	sourcePolarity: boolean | null;
	/** ソースがステレオ (`mode` = `ST`) か。ST なら in と in+1 の 2 本。読めていなければ null */
	sourceStereo: boolean | null;
	/** ソースがゲイン / ファンタム / 極性を持っているか (子一覧から判定)。分かる前は null */
	sourceHas: SourceCaps | null;
	/** チャンネルのトリム dB */
	trim: number | null;
	/** チャンネル側の極性反転 (`in.set.inv`) */
	invert: boolean;
	lowCut: {on: boolean; freq: string};
	highCut: {on: boolean; freq: string};
	gate: {on: boolean; thr: number | null};
	/** EQ。adjusted = ゲインを ±EQ_ADJUST_THRESHOLD_DB 以上動かしているバンドの数 */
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

/**
 * EQ のバンドを「動かしている」と数えるゲインの大きさ (dB)。これ未満は数えない。
 * 実機の GAME A1 の L バンドが -0.1 dB のように、ほぼ動かしていない値があるため
 */
export const EQ_ADJUST_THRESHOLD_DB = 0.5;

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
		sourcePolarity: null,
		sourceStereo: null,
		sourceHas: null,
		trim: num(flat["in/set/trim"]),
		invert: on(flat["in/set/inv"]),
		lowCut: {on: on(flat["flt/lc"]), freq: flat["flt/lcf"] ?? ""},
		highCut: {on: on(flat["flt/hc"]), freq: flat["flt/hcf"] ?? ""},
		gate: {on: on(flat["gate/on"]), thr: num(flat["gate/thr"])},
		eq: {
			on: on(flat["eq/on"]),
			adjusted: EQ_BANDS.filter((b) => {
				const g = num(flat[`eq/${b}`]);
				return g !== null && Math.abs(g) >= EQ_ADJUST_THRESHOLD_DB;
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

/**
 * ソースがその値を持っているか。実機 FW 2.0 では `g` / `vph` を持つのは LCL と AES50 (A / B / C) だけ。
 * AUX / SC / USB / CRD / MOD / PLAY / AES / USR は持たず、OSC は `pol` も持たない。
 * 持っていない値を読んでも応答は返らない (エラーも返らない) ので、子一覧で見分ける
 */
export type SourceCaps = {gain: boolean; phantom: boolean; polarity: boolean};

/** ソースのノードを引数なしで読んだ子一覧から、持っている値を判定する */
export const sourceCapsFromChildren = (children: string[]): SourceCaps => ({
	gain: children.includes("g"),
	phantom: children.includes("vph"),
	polarity: children.includes("pol"),
});

/** 入力ソース側で読む値 (`/io/in/<grp>/<in>/…`) */
export type SourceInfo = {
	gain: number | null;
	phantom: boolean | null;
	polarity: boolean | null;
	stereo: boolean | null;
	/** 持っている値。子一覧が返る前は null */
	has: SourceCaps | null;
};

export const EMPTY_SOURCE_INFO: SourceInfo = {
	gain: null,
	phantom: null,
	polarity: null,
	stereo: null,
	has: null,
};

/** ソースのノード (`/io/in/<grp>/<in>`)。引数なしで読むと子一覧が返る */
export const sourceNodeAddress = (src: ChannelSource) =>
	`/io/in/${src.grp}/${src.in}`;

/**
 * 低速ポーリングで読むアドレス。未接続なら空。
 * 持っている値が分かる前は子一覧 (ノード) と g / vph / pol / mode を全部要求する。
 * 分かったあとは持っている値と mode だけ (持っていない値は要求しても応答が無いため送らない)
 */
export const sourceAddresses = (
	src: ChannelSource | null,
	info?: SourceInfo,
): string[] => {
	if (!src) return [];
	const base = sourceNodeAddress(src);
	const has = info?.has;
	if (!has) {
		return [base, ...["g", "vph", "pol", "mode"].map((l) => `${base}/${l}`)];
	}
	const leaves: string[] = [];
	if (has.gain) leaves.push("g");
	if (has.phantom) leaves.push("vph");
	if (has.polarity) leaves.push("pol");
	leaves.push("mode");
	return leaves.map((l) => `${base}/${l}`);
};

const SOURCE_NODE = /^\/io\/in\/([^/]+)\/(\d+)$/;

/** `/io/in/<grp>/<in>` (ソースのノード) なら "grp:in" を返す */
export const sourceNodeKey = (address: string): string | null => {
	const m = SOURCE_NODE.exec(address);
	return m ? `${m[1]}:${m[2]}` : null;
};

const SOURCE_ADDR = /^\/io\/in\/([^/]+)\/(\d+)\/(g|vph|pol|mode)$/;

/**
 * `/io/in/<grp>/<in>/{g,vph,pol,mode}` の応答 (oscValueString の値) を解釈する。対象外なら null。
 * 実機 FW 2.0: g は `,sff "43.0" 0.948 43.0`、vph / pol は `,sfi "1" 1 1`、mode は `,s "ST"`
 */
export const parseSourceReply = (
	address: string,
	value: string,
): {key: string; patch: Partial<SourceInfo>} | null => {
	const m = SOURCE_ADDR.exec(address);
	if (!m) return null;
	const key = `${m[1]}:${m[2]}`;
	switch (m[3]) {
		case "vph":
			return {key, patch: {phantom: Number(value) !== 0}};
		case "pol":
			return {key, patch: {polarity: Number(value) !== 0}};
		case "mode":
			return {key, patch: {stereo: value.trim().toUpperCase() === "ST"}};
		default: {
			const db = num(value);
			return db === null ? null : {key, patch: {gain: db}};
		}
	}
};

/** ソース側の値をチャンネルの設定に入れる */
export const applySourceInfo = (
	s: ChannelSettings,
	info: SourceInfo | undefined,
): ChannelSettings =>
	info
		? {
				...s,
				gain: info.gain,
				phantom: info.phantom,
				sourcePolarity: info.polarity,
				sourceStereo: info.stereo,
				sourceHas: info.has,
			}
		: s;

/**
 * ソースがその値を持っていないと分かっているとき、その説明 (ツールチップ用)。それ以外は null。
 * 「持っていない」と「読めていない (応答待ち)」を区別するため
 */
export const missingSourceValue = (
	s: ChannelSettings,
	what: keyof SourceCaps,
): string | null => {
	if (!s.source || !s.sourceHas || s.sourceHas[what]) return null;
	const label = {gain: "ゲイン", phantom: "+48V", polarity: "ソース側の極性"}[
		what
	];
	return `このソース (${sourceLabel(s)}${s.sourceStereo ? "・ステレオ" : ""}) には${label}がありません`;
};

/**
 * ステレオのソースの説明 (入力元のバッジのツールチップ)。モノラル・未取得なら null。
 * 例: "ステレオ (LCL 3 / LCL 4 の 2 本)"
 */
export const stereoTitle = (s: ChannelSettings): string | null =>
	s.source && s.sourceStereo === true
		? `ステレオ (${s.source.grp} ${s.source.in} / ${s.source.grp} ${s.source.in + 1} の 2 本)`
		: null;

/**
 * ステレオのソースから読んだ値の説明。ペアの右側も同じ値なので左側だけ読んでいる
 * (実機: /io/in/A/10/g = A9 と同じ 8.0、/io/in/LCL/4/vph = LCL3 と同じ 1)
 */
const stereoSharedNote = (s: ChannelSettings): string | null =>
	s.sourceStereo === true
		? `ステレオ (${sourceLabel(s)}) の L/R 共通の値`
		: null;

/** 入力元の表示。ステレオのソースは 2 本分 (例 "LCL 3/4") */
export const sourceLabel = (s: ChannelSettings): string =>
	s.source
		? s.sourceStereo
			? `${s.source.grp} ${s.source.in}/${s.source.in + 1}`
			: `${s.source.grp} ${s.source.in}`
		: "なし";

/**
 * フェーダーの表示。`fdr` (卓のフェーダー位置) と `$fdr` (DCA 込みの実効値) が違うときは両方出す。
 * 例: CROWD は fdr -1.2 / DCA2 -17.6 → "-1.2 (DCA 込み -18.8)"
 */
export const faderLabel = (
	fader: number | null,
	effFader: number | null,
	fmt: (db: number | null) => string,
): string => {
	// フェーダーが -∞ なら DCA に関係なく -∞ (`fdr` と `$fdr` は別の周期で読むので一瞬ずれることがある)
	if (fader !== null && fader <= -144) return fmt(fader);
	if (
		fader !== null &&
		effFader !== null &&
		Math.abs(fader - effFader) >= 0.05
	) {
		return `${fmt(fader)} (DCA 込み ${fmt(effFader)})`;
	}
	return fmt(fader ?? effFader);
};

/** 実際の極性が反転しているか (ソースの pol XOR チャンネルの inv)。ソースの pol が不明なら inv だけで判断 */
export const effectivePolarity = (s: ChannelSettings): boolean =>
	(s.sourcePolarity ?? false) !== s.invert;

/** 極性の表示。どちらで反転しているかが分かるようにする */
export const polarityLabel = (s: ChannelSettings): string => {
	const src = s.sourcePolarity === true;
	if (src && s.invert) return "正 (ソースとチャンネルで二重反転)";
	if (src) return "反転 (ソース)";
	if (s.invert) return "反転 (チャンネル)";
	return "正";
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
	/** 表示する値。読めていなければ null */
	value: (s: ChannelSettings) => string | null;
	/** 系統の多数派と比べる値 (表示と違う基準で比べたいとき。無ければ value で比べる) */
	compare?: (s: ChannelSettings) => string | null;
	/** セルの補足説明 (ツールチップ)。例: ソースがその値を持っていないとき */
	note?: (s: ChannelSettings) => string | null;
	help: string;
};

export const SETTING_FIELDS: SettingField[] = [
	{
		id: "gain",
		label: "ゲイン",
		value: (s) => fmtDb(s.gain),
		note: (s) =>
			missingSourceValue(s, "gain") ??
			(s.gain === null ? null : stereoSharedNote(s)),
		help: "入力ソース (ステージボックス等) のヘッドアンプゲイン",
	},
	{
		id: "phantom",
		label: "+48V",
		value: (s) => (s.phantom === null ? null : onOff(s.phantom)),
		note: (s) =>
			missingSourceValue(s, "phantom") ??
			(s.phantom === null ? null : stereoSharedNote(s)),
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
		label: "極性",
		value: polarityLabel,
		compare: (s) => (effectivePolarity(s) ? "反転" : "正"),
		note: (s) => {
			const m = missingSourceValue(s, "polarity");
			if (m) return `${m}。チャンネル側の反転だけで判定しています`;
			return s.sourcePolarity === null ? null : stereoSharedNote(s);
		},
		help: "極性 (位相) 反転。ソースの POL とチャンネルの反転の両方を見る (両方 ON なら元に戻る)",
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
