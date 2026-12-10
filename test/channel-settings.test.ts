import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {parseNodeDump} from "../src/wing/node-dump";
import {
	SETTING_FIELDS,
	extractChannelSettings,
	markOutliers,
	nameFamily,
	EMPTY_SOURCE_INFO,
	applySourceInfo,
	effectivePolarity,
	faderLabel,
	missingSourceValue,
	parseSourceReply,
	sourceAddresses,
	sourceCapsFromChildren,
	sourceLabel,
	sourceNodeKey,
	stereoTitle,
} from "../src/shared/channel-settings";
import {parseChildList} from "../src/wing/scan";
import {formatDb} from "../src/shared/routing";
import {oscValueString} from "../src/wing/osc";
import {
	buildConsole,
	dumpOf,
	sourceChildrenOf,
	sourceLeafOf,
	stripKeyOf,
} from "../sim/wing-model";

const ch1Dump = fs
	.readFileSync(path.join(__dirname, "fixtures/wing-fw2/ch1.dump"), "utf8")
	.trim();

test("extractChannelSettings: 実機 ch1 (HS A1) のダンプ", () => {
	const s = extractChannelSettings(parseNodeDump(ch1Dump));
	assert.deepEqual(s.source, {grp: "A", in: 1});
	assert.equal(s.trim, 0);
	assert.equal(s.invert, false);
	assert.deepEqual(s.lowCut, {on: true, freq: "100.2"});
	assert.deepEqual(s.highCut, {on: true, freq: "8k01"});
	assert.deepEqual(s.gate, {on: true, thr: -53.5});
	assert.deepEqual(s.eq, {on: true, adjusted: 1}, "1g=-1.1 だけ動かしている");
	assert.deepEqual(s.dyn, {on: true, thr: -27.5, ratio: "2.0", gain: 6});
	assert.deepEqual(s.inserts, [], "preins.on=0 / postins.on=0");
	assert.equal(s.pan, "+10");
	assert.equal(s.gain, null, "ゲインはソース側なのでダンプには無い");
	assert.deepEqual(sourceAddresses(s.source), [
		"/io/in/A/1",
		"/io/in/A/1/g",
		"/io/in/A/1/vph",
		"/io/in/A/1/pol",
		"/io/in/A/1/mode",
	]);
});

test("extractChannelSettings: EQ は ±0.5 dB 未満のバンドを数えない", () => {
	const eq = (gains: Record<string, string>) =>
		extractChannelSettings(
			Object.fromEntries([
				["eq/on", "1"],
				...Object.entries(gains).map(([b, g]) => [`eq/${b}`, g]),
			]),
		).eq.adjusted;
	// 実機 GAME A1: L バンドだけ -0.1 dB
	assert.equal(eq({lg: "-0.1", "1g": "0.0", hg: "0.0"}), 0);
	assert.equal(eq({lg: "-0.5", "1g": "0.4"}), 1);
	assert.equal(eq({lg: "-1.1", "2g": "+3.0", hg: "0.6"}), 3);
});

test("extractChannelSettings: 未接続 (OFF) とインサート", () => {
	const s = extractChannelSettings({
		"in/conn/grp": "OFF",
		"in/conn/in": "1",
		"preins/on": "1",
		"preins/ins": "FX1",
		"postins/on": "1",
		"postins/ins": "FX3",
	});
	assert.equal(s.source, null);
	assert.deepEqual(sourceAddresses(null), []);
	assert.deepEqual(s.inserts, ["PRE FX1", "POST FX3"]);
});

test("parseSourceReply: 実機 FW 2.0 の /io/in/<grp>/<in>/{g,vph,pol,mode} の応答", () => {
	// 実機の応答をそのまま oscValueString に通す
	const val = (types: string, args: Array<string | number>) =>
		oscValueString({address: "", types, args})!;
	assert.deepEqual(
		parseSourceReply("/io/in/A/1/g", val(",sff", ["43.0", 0.9484536, 43.0])),
		{key: "A:1", patch: {gain: 43}},
	);
	assert.deepEqual(
		parseSourceReply("/io/in/A/1/vph", val(",sfi", ["0", 0, 0])),
		{key: "A:1", patch: {phantom: false}},
	);
	assert.deepEqual(
		parseSourceReply("/io/in/A/1/pol", val(",sfi", ["1", 1, 1])),
		{key: "A:1", patch: {polarity: true}},
	);
	assert.deepEqual(
		parseSourceReply("/io/in/LCL/3/vph", val(",sfi", ["1", 1, 1])),
		{key: "LCL:3", patch: {phantom: true}},
	);
	assert.deepEqual(parseSourceReply("/io/in/LCL/3/mode", val(",s", ["ST"])), {
		key: "LCL:3",
		patch: {stereo: true},
	});
	assert.deepEqual(parseSourceReply("/io/in/A/2/mode", "M"), {
		key: "A:2",
		patch: {stereo: false},
	});
	// CRD は g / vph に応答しないが pol はある
	assert.deepEqual(parseSourceReply("/io/in/CRD/23/pol", "0"), {
		key: "CRD:23",
		patch: {polarity: false},
	});
	assert.equal(parseSourceReply("/io/in/A/1/name", "x"), null);
	assert.equal(parseSourceReply("/ch/1/fdr", "0"), null);
	// 持っている値が分かる前は、子一覧 (ノード) と全部の値を要求する
	assert.deepEqual(sourceAddresses({grp: "CRD", in: 23}), [
		"/io/in/CRD/23",
		"/io/in/CRD/23/g",
		"/io/in/CRD/23/vph",
		"/io/in/CRD/23/pol",
		"/io/in/CRD/23/mode",
	]);
});

test("極性: ソースの pol とチャンネルの inv の XOR で比べ、どちらで反転しているかを表示する", () => {
	const base = extractChannelSettings(parseNodeDump(ch1Dump));
	const field = SETTING_FIELDS.find((f) => f.id === "invert")!;
	const cases: Array<[boolean | null, boolean, string, string]> = [
		// [ソース pol, チャンネル inv, 表示, 比べる値]
		[true, false, "反転 (ソース)", "反転"], // 実機の HS / MIC
		[false, false, "正", "正"],
		[false, true, "反転 (チャンネル)", "反転"],
		[true, true, "正 (ソースとチャンネルで二重反転)", "正"],
		[null, false, "正", "正"], // pol を読めていない
	];
	for (const [pol, inv, label, cmp] of cases) {
		const s = {...base, sourcePolarity: pol, invert: inv};
		assert.equal(field.value(s), label, `pol=${pol} inv=${inv}`);
		assert.equal(field.compare!(s), cmp, `pol=${pol} inv=${inv}`);
		assert.equal(effectivePolarity(s), cmp === "反転");
	}
	// ソースで反転した HS 7 本 + どちらも反転していない 1 本 → 1 本だけが違う
	const hs = [...Array(7).fill(true), false].map((pol) =>
		field.compare!({...base, sourcePolarity: pol}),
	);
	assert.deepEqual(markOutliers(hs).outlier, [...Array(7).fill(false), true]);
});

test("applySourceInfo / sourceLabel: ステレオのソースは 2 本分を表示", () => {
	const base = extractChannelSettings({
		"in/conn/grp": "LCL",
		"in/conn/in": "3",
	});
	assert.equal(sourceLabel(base), "LCL 3", "mode を読む前");
	const st = applySourceInfo(base, {
		gain: null,
		phantom: true,
		polarity: false,
		stereo: true,
		has: null,
	});
	assert.equal(sourceLabel(st), "LCL 3/4");
	assert.equal(st.phantom, true);
	assert.equal(st.sourcePolarity, false);
	assert.equal(
		sourceLabel(applySourceInfo(base, {...EMPTY_SOURCE_INFO, stereo: false})),
		"LCL 3",
	);
	assert.equal(
		sourceLabel(extractChannelSettings({"in/conn/grp": "OFF"})),
		"なし",
	);
});

test("faderLabel: fdr と $fdr (DCA 込み) が違うときは両方出す", () => {
	// 実機 CH34 CROWD: /ch/34/fdr ,sff "-1.2" 0.72 -1.2、/ch/34/$fdr ,sff "-18.8" 0.39 -18.8 (DCA2 -17.6)
	assert.equal(faderLabel(-1.2, -18.8, formatDb), "-1.2 (DCA 込み -18.8)");
	assert.equal(faderLabel(0, 0, formatDb), "0.0");
	assert.equal(faderLabel(-1.2, null, formatDb), "-1.2", "$fdr 未取得");
	assert.equal(faderLabel(null, -5, formatDb), "-5.0");
	assert.equal(faderLabel(-144, -144, formatDb), "-∞");
	assert.equal(
		faderLabel(-144, -18.8, formatDb),
		"-∞",
		"フェーダーを下げた直後",
	);
	assert.equal(faderLabel(null, null, formatDb), "?");
});

// 実機 FW 2.0 のソースの子一覧 (`/io/in/<grp>/1`、2026-12-10 取得)
const SOURCE_CHILDREN: Record<string, string> = {
	LCL: "mode g vph mute pol col name icon tags $ha rmt $ract $rdest rcvc $mute",
	A: "mode g vph mute pol col name icon tags $ha rmt $ract $rdest rcvc $mute",
	CRD: "mode mute pol col name icon tags $mute",
	AUX: "mode mute pol col name icon tags $mute",
	USR: "mode mute pol col name icon tags $mute user",
	OSC: "mode mute col name icon tags $mute osc",
};

test("sourceCapsFromChildren: 実機の子一覧から g / vph / pol の有無を判定する", () => {
	const caps = (grp: string) => {
		// 実機の応答は子ごとに 1 引数 (,ssss…)
		const list = parseChildList(SOURCE_CHILDREN[grp]!.split(" "));
		assert.ok(list, grp);
		return sourceCapsFromChildren(list);
	};
	assert.deepEqual(caps("LCL"), {gain: true, phantom: true, polarity: true});
	assert.deepEqual(caps("A"), {gain: true, phantom: true, polarity: true});
	assert.deepEqual(caps("CRD"), {gain: false, phantom: false, polarity: true});
	assert.deepEqual(caps("AUX"), {gain: false, phantom: false, polarity: true});
	assert.deepEqual(caps("USR"), {gain: false, phantom: false, polarity: true});
	assert.deepEqual(caps("OSC"), {gain: false, phantom: false, polarity: false});
	assert.equal(sourceNodeKey("/io/in/CRD/23"), "CRD:23");
	assert.equal(sourceNodeKey("/io/in/CRD/23/g"), null);
});

test("持っていない値: 要求しない・ツールチップで「無い」と分かる", () => {
	const crd = extractChannelSettings({
		"in/conn/grp": "CRD",
		"in/conn/in": "23",
	});
	const info = {
		...EMPTY_SOURCE_INFO,
		has: {gain: false, phantom: false, polarity: true},
		polarity: false,
	};
	// 分かったあとは g / vph を送らない (応答が無い要求を投げ続けないため)。子一覧も読み直さない
	assert.deepEqual(sourceAddresses(crd.source, info), [
		"/io/in/CRD/23/pol",
		"/io/in/CRD/23/mode",
	]);
	assert.deepEqual(
		sourceAddresses(
			{grp: "A", in: 1},
			{...EMPTY_SOURCE_INFO, has: {gain: true, phantom: true, polarity: true}},
		),
		["/io/in/A/1/g", "/io/in/A/1/vph", "/io/in/A/1/pol", "/io/in/A/1/mode"],
	);
	assert.deepEqual(
		sourceAddresses(
			{grp: "OSC", in: 1},
			{
				...EMPTY_SOURCE_INFO,
				has: {gain: false, phantom: false, polarity: false},
			},
		),
		["/io/in/OSC/1/mode"],
	);

	const field = (id: string) => SETTING_FIELDS.find((f) => f.id === id)!;
	const s = applySourceInfo(crd, info);
	assert.equal(field("gain").value(s), null, "セルは「—」のまま");
	assert.equal(
		field("gain").note!(s),
		"このソース (CRD 23) にはゲインがありません",
	);
	assert.equal(
		field("phantom").note!(s),
		"このソース (CRD 23) には+48Vがありません",
	);
	assert.equal(field("invert").note!(s), null, "CRD は pol を持つ");
	// 「無い」(null) は系統の比較に入らない
	assert.deepEqual(
		markOutliers([field("gain").value(s), "+32.0", "+32.0"]).outlier,
		[false, false, false],
	);

	// 持っているはずなのに読めていないとき / 子一覧の前は note を出さない (画面は「WING から読めていません」)
	const a1 = extractChannelSettings({"in/conn/grp": "A", "in/conn/in": "1"});
	assert.equal(field("gain").note!(a1), null);
	assert.equal(
		field("gain").note!(
			applySourceInfo(a1, {
				...EMPTY_SOURCE_INFO,
				has: {gain: true, phantom: true, polarity: true},
			}),
		),
		null,
	);

	// OSC のソースは pol も無い: チャンネル側の inv だけで判定する
	const osc = applySourceInfo(
		{
			...extractChannelSettings({"in/conn/grp": "OSC", "in/conn/in": "2"}),
			invert: true,
		},
		{...EMPTY_SOURCE_INFO, has: {gain: false, phantom: false, polarity: false}},
	);
	assert.equal(field("invert").value(osc), "反転 (チャンネル)");
	assert.equal(
		field("invert").note!(osc),
		"このソース (OSC 2) にはソース側の極性がありません。チャンネル側の反転だけで判定しています",
	);
});

test("シミュレータ: ソースの子一覧と、持っていない値に応答しないこと", () => {
	const sim = buildConsole();
	assert.deepEqual(
		sourceChildrenOf("/io/in/CRD/23"),
		SOURCE_CHILDREN["CRD"]!.split(" "),
	);
	assert.deepEqual(
		sourceChildrenOf("/io/in/A/1"),
		SOURCE_CHILDREN["A"]!.split(" "),
	);
	assert.deepEqual(
		sourceChildrenOf("/io/in/OSC/1"),
		SOURCE_CHILDREN["OSC"]!.split(" "),
	);
	assert.equal(sourceChildrenOf("/io/in/A/1/g"), null);
	// REMOTE MIC A1 (ch7) は CRD 17: g / vph は無応答、pol / mode はある
	assert.equal(sourceLeafOf(sim, "/io/in/CRD/17/g"), null);
	assert.equal(sourceLeafOf(sim, "/io/in/CRD/17/vph"), null);
	assert.ok(sourceLeafOf(sim, "/io/in/CRD/17/pol"));
	assert.ok(sourceLeafOf(sim, "/io/in/CRD/17/mode"));
	assert.ok(sourceLeafOf(sim, "/io/in/A/1/g"));
	const ch7 = extractChannelSettings(
		parseNodeDump(dumpOf(sim.get(stripKeyOf("ch", 7))!)),
	);
	assert.deepEqual(ch7.source, {grp: "CRD", in: 17});
});

test("ステレオのソース: 入力元・ツールチップをペアで出す", () => {
	const crd = (stereo: boolean | null, inNo = 31) =>
		applySourceInfo(
			extractChannelSettings({
				"in/conn/grp": "CRD",
				"in/conn/in": String(inNo),
			}),
			{
				...EMPTY_SOURCE_INFO,
				stereo,
				has: {gain: false, phantom: false, polarity: true},
				polarity: false,
			},
		);
	// ステレオ: MUSIC (CRD 31/32)
	assert.equal(sourceLabel(crd(true)), "CRD 31/32");
	assert.equal(
		missingSourceValue(crd(true), "gain"),
		"このソース (CRD 31/32・ステレオ) にはゲインがありません",
	);
	assert.equal(stereoTitle(crd(true)), "ステレオ (CRD 31 / CRD 32 の 2 本)");
	// モノラル: REMOTE MIC A1 (CRD 17)
	assert.equal(sourceLabel(crd(false, 17)), "CRD 17");
	assert.equal(
		missingSourceValue(crd(false, 17), "phantom"),
		"このソース (CRD 17) には+48Vがありません",
	);
	assert.equal(stereoTitle(crd(false, 17)), null);
	// mode が未取得ならステレオ扱いしない
	assert.equal(sourceLabel(crd(null)), "CRD 31");
	assert.equal(stereoTitle(crd(null)), null);
	assert.equal(
		missingSourceValue(crd(null), "gain"),
		"このソース (CRD 31) にはゲインがありません",
	);
	assert.equal(
		stereoTitle(extractChannelSettings({"in/conn/grp": "OFF"})),
		null,
	);

	// ステレオのソースの値は L/R 共通 (右側も同じ値なので左側だけ読む)
	const lcl = applySourceInfo(
		extractChannelSettings({"in/conn/grp": "LCL", "in/conn/in": "3"}),
		{
			gain: 15,
			phantom: true,
			polarity: false,
			stereo: true,
			has: {gain: true, phantom: true, polarity: true},
		},
	);
	const note = (id: string) =>
		SETTING_FIELDS.find((f) => f.id === id)!.note!(lcl);
	assert.equal(note("gain"), "ステレオ (LCL 3/4) の L/R 共通の値");
	assert.equal(note("phantom"), "ステレオ (LCL 3/4) の L/R 共通の値");
	assert.equal(note("invert"), "ステレオ (LCL 3/4) の L/R 共通の値");
	// モノラルなら補足は無い
	assert.equal(
		SETTING_FIELDS.find((f) => f.id === "gain")!.note!({
			...lcl,
			sourceStereo: false,
		}),
		null,
	);
});

test("nameFamily: 末尾の (英字) 番号を除いて系統にする", () => {
	assert.equal(nameFamily("HS A1"), "HS");
	assert.equal(nameFamily("HS B4"), "HS");
	assert.equal(nameFamily("REMOTE MIC B5"), "REMOTE MIC");
	assert.equal(nameFamily("GAME A2"), "GAME");
	assert.equal(nameFamily("MIC A5"), "MIC");
	assert.equal(nameFamily("MUSIC"), "MUSIC");
	assert.equal(nameFamily("STAGE TALKBACK"), "STAGE TALKBACK");
	assert.equal(nameFamily("CH 7"), "CH");
});

test("markOutliers: 多数派と違う値だけに印を付ける", () => {
	assert.deepEqual(markOutliers(["0.0", "0.0", "+6.0", "0.0"]), {
		outlier: [false, false, true, false],
		majority: "0.0",
	});
	// 同数で割れているときはどちらが正しいか分からないので付けない
	assert.deepEqual(markOutliers(["ON", "OFF"]).outlier, [false, false]);
	// 読めていない値 (null) は比べない
	assert.deepEqual(markOutliers(["ON", null, "ON", "OFF"]).outlier, [
		false,
		false,
		false,
		true,
	]);
	assert.deepEqual(markOutliers(["ON"]).outlier, [false]);
	assert.deepEqual(markOutliers([]).outlier, []);
});

test("SETTING_FIELDS: 表示値", () => {
	const s = extractChannelSettings(parseNodeDump(ch1Dump));
	const v = Object.fromEntries(SETTING_FIELDS.map((f) => [f.id, f.value(s)]));
	assert.deepEqual(v, {
		gain: null,
		phantom: null,
		trim: "0.0",
		invert: "正",
		lowCut: "100.2",
		highCut: "8k01",
		gate: "ON -53.5",
		eq: "ON (1 バンド)",
		dyn: "ON -27.5 / 2.0",
		inserts: "なし",
	});
	const g = SETTING_FIELDS.find((f) => f.id === "gain")!;
	assert.equal(g.value({...s, gain: 32}), "+32.0");
	assert.equal(g.value({...s, gain: -144}), "-∞");
});

test("シミュレータ: ch1 の設定が実機ダンプと同じ・ソースのゲインに応答する", () => {
	const sim = buildConsole();
	const fromSim = extractChannelSettings(
		parseNodeDump(dumpOf(sim.get(stripKeyOf("ch", 1))!)),
	);
	const real = extractChannelSettings(parseNodeDump(ch1Dump));
	assert.deepEqual({...fromSim, pan: real.pan}, real);

	const args = sourceLeafOf(sim, "/io/in/A/1/g");
	assert.ok(args);
	const v = oscValueString({
		address: "",
		types: "",
		args: args.map((a) => a.value),
	});
	assert.deepEqual(parseSourceReply("/io/in/A/1/g", v!)?.patch, {gain: 32});
	// 実機と同じく HS のソースは極性反転、MUSIC (LCL 3) はステレオ
	const sv = (addr: string) => {
		const a = sourceLeafOf(sim, addr)!;
		return parseSourceReply(
			addr,
			oscValueString({address: "", types: "", args: a.map((x) => x.value)})!,
		)?.patch;
	};
	assert.deepEqual(sv("/io/in/A/1/pol"), {polarity: true});
	// GAME A1 = A 9/10 (ステレオ、pol=0)、CROWD = LCL 3/4 (ステレオ)、HS A1 = A 1 (モノラル)
	assert.deepEqual(sv("/io/in/A/9/pol"), {polarity: false});
	assert.deepEqual(sv("/io/in/A/9/mode"), {stereo: true});
	assert.deepEqual(sv("/io/in/A/9/g"), {gain: 8});
	assert.deepEqual(sv("/io/in/LCL/3/mode"), {stereo: true});
	assert.deepEqual(sv("/io/in/B/1/pol"), {polarity: true}, "HS B1 = B 1");
	assert.deepEqual(
		sv("/io/in/CRD/31/mode"),
		{stereo: true},
		"MUSIC (CRD 31/32)",
	);
	assert.deepEqual(sv("/io/in/A/1/mode"), {stereo: false});
	assert.equal(
		sourceLeafOf(sim, "/io/in/A/99/g"),
		null,
		"つながっていないソースは無応答",
	);
	// 現場でずれた状態の再現: HS A3 はトリム +6
	const ch3 = extractChannelSettings(
		parseNodeDump(dumpOf(sim.get(stripKeyOf("ch", 3))!)),
	);
	assert.equal(ch3.trim, 6);
});
