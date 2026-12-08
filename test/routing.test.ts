import {test} from "node:test";
import assert from "node:assert/strict";
import {
	dbToFader,
	estimateFlowDb,
	isBlockedByFader,
	isFaderDown,
	resolveSend,
	sendPrefix,
} from "../src/shared/routing";
import {normalizeConfig, createDefaultConfig} from "../src/shared/config";
import type {StripState} from "../src/shared/types";

const strip = (
	params: Record<string, string>,
	patch: Partial<StripState> = {},
): StripState => ({
	kind: "ch",
	index: 1,
	name: "",
	color: 1,
	mute: false,
	effMute: 0,
	fader: 0,
	effFader: 0,
	params,
	dumpLoaded: false,
	updatedAt: 0,
	...patch,
});

test("sendPrefix: 経路の有無", () => {
	assert.equal(sendPrefix("ch", 1, "bus", 3), "send/3");
	assert.equal(sendPrefix("ch", 1, "main", 2), "main/2");
	assert.equal(sendPrefix("ch", 1, "mtx", 4), "send/MX4");
	assert.equal(sendPrefix("bus", 3, "bus", 3), null);
	assert.equal(sendPrefix("bus", 2, "bus", 3), "send/3");
	assert.equal(sendPrefix("main", 1, "bus", 3), null);
	assert.equal(sendPrefix("main", 1, "main", 2), null);
	assert.equal(sendPrefix("main", 1, "mtx", 2), "send/MX2");
});

test("resolveSend: ch → bus", () => {
	const s = strip({
		"send/3/on": "1",
		"send/3/lvl": "-6.0",
		"send/3/mode": "POST",
		"send/3/pon": "0",
		"send/4/on": "1",
		"send/4/lvl": "-oo",
		"send/4/mode": "PRE",
	});
	const a = resolveSend(s, "ch", 1, "bus", 3);
	assert.equal(a.active, true);
	assert.equal(a.level, -6);
	assert.equal(a.tap, "POST");
	const b = resolveSend(s, "ch", 1, "bus", 4);
	assert.equal(b.on, true);
	assert.equal(b.active, false, "レベル -∞ は送られない扱い");
	const c = resolveSend(s, "ch", 1, "bus", 5);
	assert.equal(c.known, false);
});

test("resolveSend: main 送りは pre スイッチでタップを決める", () => {
	const s = strip({"main/1/on": "1", "main/1/lvl": "0.0", "main/1/pre": "1"});
	const r = resolveSend(s, "ch", 1, "main", 1);
	assert.equal(r.active, true);
	assert.equal(r.tap, "PRE");
});

test("estimateFlowDb: ミュート / pre always on", () => {
	const params = {
		"send/1/on": "1",
		"send/1/lvl": "-10",
		"send/1/mode": "PRE",
		"send/1/pon": "0",
	};
	const meter: [number, number, number, number] = [-20, -22, -40, -40];
	const s = strip(params);
	const send = resolveSend(s, "ch", 1, "bus", 1);
	assert.equal(
		estimateFlowDb(s, meter, send),
		-30,
		"PRE は入力メーター + センド",
	);

	const muted = strip(params, {effMute: 1});
	assert.equal(estimateFlowDb(muted, meter, send), null);

	const pon = strip({...params, "send/1/pon": "1"}, {effMute: 1});
	const sendPon = resolveSend(pon, "ch", 1, "bus", 1);
	assert.equal(estimateFlowDb(pon, meter, sendPon), -30);

	const post = strip({...params, "send/1/mode": "POST"});
	const sendPost = resolveSend(post, "ch", 1, "bus", 1);
	assert.equal(
		estimateFlowDb(post, meter, sendPost),
		-50,
		"POST は出力メーター + センド",
	);
});

test("dbToFader: WING の正規化値と一致", () => {
	assert.equal(dbToFader(0), 0.75);
	assert.equal(dbToFader(-2), 0.7);
	assert.equal(dbToFader(3), 0.825);
	assert.equal(dbToFader(10), 1);
	assert.equal(dbToFader(-144), 0);
});

test("normalizeConfig: 不正値の補正と既定値補完", () => {
	const c = normalizeConfig({
		wing: {address: " 10.0.0.5 ", oscPort: "abc"},
		rows: [
			{id: "x", kind: "bus", index: 99, label: "A"},
			{id: "x", kind: "ch", index: 1},
			{kind: "main", index: 2},
		],
	});
	assert.equal(c.wing.address, "10.0.0.5");
	assert.equal(c.wing.oscPort, 2223);
	assert.equal(c.rows.length, 2, "ch は出力先にできないので捨てる");
	assert.equal(c.rows[0]!.index, 16, "bus は 16 まで");
	assert.notEqual(c.rows[1]!.id, "x");
	assert.deepEqual(c.columns, createDefaultConfig().columns);
});

test("isBlockedByFader: 入力元のフェーダー -∞ でポストフェーダーのセンドは流れない", () => {
	// 実機 (FW 2.0) の BUS1 `A (LEFT)`: fdr=-oo、MAIN1〜3 へ POST 0.0
	const params = {"main/1/on": "1", "main/1/lvl": "0.0", "main/1/pre": "0"};
	const meter: [number, number, number, number] = [-20, -20, -20, -20];
	const bus1 = strip(params, {kind: "bus", fader: -144, effFader: -144});
	const toMain = resolveSend(bus1, "bus", 1, "main", 1);
	assert.equal(toMain.active, true, "設定としては送っている");
	assert.equal(toMain.tap, "POST");
	assert.equal(isFaderDown(bus1), true);
	assert.equal(isBlockedByFader(bus1, toMain), true);
	assert.equal(estimateFlowDb(bus1, meter, toMain), null);

	// フェーダーが上がっていれば流れる
	const up = strip(params, {kind: "bus", fader: 0, effFader: 0});
	assert.equal(
		isBlockedByFader(up, resolveSend(up, "bus", 1, "main", 1)),
		false,
	);

	// $fdr (DCA 込み) が無ければ fdr を見る。DCA で下がっていれば $fdr が優先
	assert.equal(isFaderDown(strip({}, {fader: -144, effFader: null})), true);
	assert.equal(isFaderDown(strip({}, {fader: 0, effFader: -144})), true);
	assert.equal(isFaderDown(strip({}, {fader: null, effFader: null})), false);
	assert.equal(isFaderDown(undefined), false);

	// PRE のセンドはフェーダーに関係なく流れる (走者ヘッドセット用の BUS9〜16 など)
	const pre = strip(
		{"send/9/on": "1", "send/9/lvl": "-23.5", "send/9/mode": "PRE"},
		{fader: -144, effFader: -144},
	);
	const toHs = resolveSend(pre, "ch", 1, "bus", 9);
	assert.equal(isBlockedByFader(pre, toHs), false);
	assert.equal(estimateFlowDb(pre, meter, toHs), -43.5);

	// GRP もポストフェーダー
	const grp = strip(
		{"send/1/on": "1", "send/1/lvl": "0", "send/1/mode": "GRP"},
		{fader: -144, effFader: -144},
	);
	assert.equal(
		isBlockedByFader(grp, resolveSend(grp, "ch", 1, "bus", 1)),
		true,
	);
});

test("normalizeConfig: desktop.minimizeToTray (以前の設定ファイルには無いので既定 OFF)", () => {
	assert.deepEqual(createDefaultConfig().desktop, {minimizeToTray: false});
	const old = normalizeConfig({wing: {address: "192.168.10.107"}});
	assert.equal(old.desktop.minimizeToTray, false);
	const on = normalizeConfig({desktop: {minimizeToTray: true}});
	assert.equal(on.desktop.minimizeToTray, true);
	const bad = normalizeConfig({desktop: "yes"});
	assert.equal(bad.desktop.minimizeToTray, false);
});
