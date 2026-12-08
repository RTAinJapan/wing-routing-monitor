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
	parseSourceReply,
	sourceAddresses,
} from "../src/shared/channel-settings";
import {oscValueString} from "../src/wing/osc";
import {
	buildConsole,
	dumpOf,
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
		"/io/in/A/1/g",
		"/io/in/A/1/vph",
	]);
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

test("parseSourceReply: /io/in/<grp>/<in>/{g,vph}", () => {
	assert.deepEqual(parseSourceReply("/io/in/A/1/g", "32.5"), {
		key: "A:1",
		field: "gain",
		value: 32.5,
	});
	assert.deepEqual(parseSourceReply("/io/in/LCL/8/vph", "1"), {
		key: "LCL:8",
		field: "phantom",
		value: true,
	});
	assert.equal(parseSourceReply("/io/in/A/1/name", "x"), null);
	assert.equal(parseSourceReply("/ch/1/fdr", "0"), null);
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
	assert.deepEqual(parseSourceReply("/io/in/A/1/g", v!)?.value, 32);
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
