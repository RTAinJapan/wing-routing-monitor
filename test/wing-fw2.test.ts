/**
 * 実機 WING (FW 2.0) で取ったデータ (test/fixtures/wing-fw2/) を使うテスト。
 * 取得: 2026-12-05、`/?` = WING,192.168.10.107,RTAinJapanWing,ngc-full,S220900391BV2,2.0-0-g6617206f:release
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {parseNodeDump} from "../src/wing/node-dump";
import {
	NameScan,
	parseChildList,
	scanRequests,
	supportsSourceName,
} from "../src/wing/scan";
import {resolveSend} from "../src/shared/routing";
import {oscValueString} from "../src/wing/osc";
import {importColumns, importRows} from "../src/shared/layout-import";
import type {ScannedStrip, StripKind, StripState} from "../src/shared/types";
import {
	buildConsole,
	childrenOf,
	dumpOf,
	leafOf,
	loadFw2SendList,
	stripKeyOf,
} from "../sim/wing-model";

const dir = path.join(__dirname, "fixtures/wing-fw2");
const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8").trim();

/** client.ts と同じく send/… と main/… だけを残す */
const routeParams = (flat: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(flat).filter(([k]) => /^(send|main)\//.test(k)),
	);

const stateFromDump = (
	kind: StripKind,
	index: number,
	dump: string,
	dumpLoaded = true,
): StripState => {
	const flat = parseNodeDump(dump);
	return {
		kind,
		index,
		name: flat["name"] ?? "",
		color: Number(flat["col"]),
		mute: flat["mute"] === "1",
		effMute: 0,
		fader: 0,
		effFader: 0,
		params: routeParams(flat),
		dumpLoaded,
		updatedAt: 0,
	};
};

// ---------------------------------------------------------------------------
// 子一覧と $name の有無
// ---------------------------------------------------------------------------

test("parseChildList / supportsSourceName: FW 2.0 の /ch/1 には $name が無い", () => {
	const children = read("ch1.children").split(" ");
	// 実機の応答は子ごとに 1 引数 (,ssss…)
	const list = parseChildList(children);
	assert.ok(list);
	assert.ok(list.includes("name"));
	assert.ok(list.includes("$mute"));
	assert.equal(supportsSourceName(list), false);
	// 空白区切りの 1 文字列でも読める
	assert.deepEqual(parseChildList([read("ch1.children")]), list);
	assert.equal(supportsSourceName([...list, "$name", "$col"]), true);
	// ノードダンプや数値応答は子一覧ではない
	assert.equal(parseChildList([read("ch1.dump")]), null);
	assert.equal(parseChildList(["0", 0.5, 0]), null);
	assert.equal(parseChildList([]), null);
});

test("scanRequests: $name 非対応なら $name を要求せず、そろった時点で終わる", () => {
	const reqs = scanRequests({sourceName: false});
	assert.equal(reqs.length, 40 + 8 + 16 + 4 + 8 + 16 * 4 * 2);
	assert.ok(reqs.every((r) => r.leaf !== "$name"));
	const scan = new NameScan(reqs);
	for (const r of reqs)
		scan.handle(r.address, r.address === "/ch/1/name" ? "HS A1" : "0");
	assert.equal(scan.done, true, "$name を待たない");
	assert.deepEqual(scan.result()[0], {kind: "ch", index: 1, name: "HS A1"});
});

// ---------------------------------------------------------------------------
// ノードダンプ → 経路
// ---------------------------------------------------------------------------

test("実機ダンプ: ch1 (HS A1) のセンド", () => {
	const ch1 = stateFromDump("ch", 1, read("ch1.dump"));
	assert.equal(ch1.name, "HS A1");
	assert.equal(ch1.color, 3);

	const hs = resolveSend(ch1, "ch", 1, "bus", 9);
	assert.equal(hs.active, true);
	assert.equal(hs.level, -23.5);
	assert.equal(hs.tap, "PRE");

	const left = resolveSend(ch1, "ch", 1, "bus", 1);
	assert.equal(left.active, true);
	assert.equal(left.tap, "POST");

	const hs2 = resolveSend(ch1, "ch", 1, "bus", 10);
	assert.equal(hs2.on, true);
	assert.equal(hs2.active, false, "on=1 でも lvl=-oo は送られない");

	const main = resolveSend(ch1, "ch", 1, "main", 1);
	assert.equal(main.possible, true);
	assert.equal(main.active, false);

	const mtx = resolveSend(ch1, "ch", 1, "mtx", 1);
	assert.equal(
		mtx.possible,
		false,
		"FW 2.0 の ch には MATRIX 宛てのセンドが無い",
	);
});

test("実機ダンプ: ダンプを受け取る前は経路の有無を決めない", () => {
	const ch1 = stateFromDump("ch", 1, read("ch1.dump"), false);
	ch1.params = {};
	const mtx = resolveSend(ch1, "ch", 1, "mtx", 1);
	assert.equal(mtx.possible, true);
	assert.equal(mtx.known, false);
});

test("実機ダンプ: bus9 (HS A1) は BUS1〜8 と MATRIX にだけ送れる", () => {
	const bus9 = stateFromDump("bus", 9, read("bus9.dump"));
	assert.equal(bus9.name, "HS A1");
	assert.equal(parseNodeDump(read("bus9.dump"))["busmode"], "PRE");
	assert.equal(resolveSend(bus9, "bus", 9, "bus", 1).possible, true);
	assert.equal(resolveSend(bus9, "bus", 9, "bus", 8).possible, true);
	assert.equal(
		resolveSend(bus9, "bus", 9, "bus", 10).possible,
		false,
		"bus → BUS9〜16 は無い",
	);
	assert.equal(resolveSend(bus9, "bus", 9, "bus", 9).possible, false);
	assert.equal(resolveSend(bus9, "bus", 9, "main", 1).possible, true);
	assert.equal(resolveSend(bus9, "bus", 9, "mtx", 8).possible, true);
	assert.equal(resolveSend(bus9, "bus", 9, "main", 1).tap, "POST");
});

test("実機ダンプ: main1 (STREAM) は MATRIX にだけ送れる", () => {
	const main1 = stateFromDump("main", 1, read("main1.dump"));
	assert.equal(main1.name, "STREAM");
	assert.equal(resolveSend(main1, "main", 1, "mtx", 1).possible, true);
	assert.equal(resolveSend(main1, "main", 1, "bus", 1).possible, false);
	assert.equal(resolveSend(main1, "main", 1, "main", 2).possible, false);
});

// ---------------------------------------------------------------------------
// 取り込み
// ---------------------------------------------------------------------------

test("取り込み: 実機の名前から出力先 17 本 (MAIN1〜3, BUS1〜6, BUS9〜16)", () => {
	const scanned: ScannedStrip[] = loadFw2SendList().map((s) => ({
		kind: s.kind,
		index: s.index,
		name: s.name,
		...(s.kind === "bus"
			? {
					toMain: s.sends.filter((d) => d.kind === "main").map((d) => d.index),
				}
			: {}),
	}));
	const rows = importRows(scanned, [], {keepLabels: false});
	assert.deepEqual(
		rows.map((r) => `${r.kind}${r.index}`),
		[
			"main1",
			"main2",
			"main3",
			...[1, 2, 3, 4, 5, 6].map((n) => `bus${n}`),
			...[9, 10, 11, 12, 13, 14, 15, 16].map((n) => `bus${n}`),
		],
	);
	const cols = importColumns(scanned, [], {keepLabels: false});
	assert.equal(cols.length, 39 + 8 + 2, "名前の無い ch37 は入らない");
	assert.deepEqual(
		cols.slice(-2).map((c) => `${c.kind}${c.index}`),
		["bus1", "bus2"],
		"MAIN に送っている BUS1 `A (LEFT)` / BUS2 `B (RIGHT)` が最後に入る",
	);
});

test("取り込み: シミュレータの応答で NameScan を回すと BUS1 / BUS2 が入力に入る", () => {
	const sim = buildConsole();
	const fw2 = {sourceNames: false};
	const scan = new NameScan(scanRequests({sourceName: false}));
	for (const r of scan.requests) {
		const args = leafOf(sim.get(stripKeyOf(r.kind, r.index))!, r.leaf, fw2);
		assert.ok(args, `${r.address} に応答がある`);
		const v = oscValueString({
			address: r.address,
			types: "",
			args: args.map((a) => a.value),
		});
		scan.handle(r.address, v!);
	}
	assert.equal(scan.done, true);
	const found = scan.result();
	assert.deepEqual(
		found.find((s) => s.kind === "bus" && s.index === 1)?.toMain,
		[1, 2, 3],
	);
	assert.deepEqual(
		found.find((s) => s.kind === "bus" && s.index === 9)?.toMain,
		[],
	);
	const cols = importColumns(found, [], {keepLabels: false});
	assert.deepEqual(
		cols.filter((c) => c.kind === "bus").map((c) => c.index),
		[1, 2],
	);
});

// ---------------------------------------------------------------------------
// シミュレータが実機と同じ形の応答を返すこと
// ---------------------------------------------------------------------------

const routeKeys = (dump: string) =>
	Object.keys(routeParams(parseNodeDump(dump))).sort();

test("シミュレータ: センド一覧 (fixture) を読める", () => {
	const list = loadFw2SendList();
	assert.equal(list.length, 40 + 8 + 16 + 4);
	const ch30 = list.find((s) => s.kind === "ch" && s.index === 30)!;
	assert.equal(ch30.name, "GAME B2");
	assert.equal(ch30.fdr, -144);
	assert.deepEqual(
		ch30.sends.map((d) => `${d.kind}${d.index}@${d.lvl}${d.tap ?? ""}`),
		[
			"bus2@0POST",
			"bus6@0POST",
			"bus13@-21.5PRE",
			"bus14@-20.5PRE",
			"bus15@-18PRE",
		],
	);
	const bus1 = list.find((s) => s.kind === "bus" && s.index === 1)!;
	assert.equal(bus1.name, "A (LEFT)");
	assert.equal(bus1.busmode, "POST");
	assert.equal(bus1.sends.length, 3);
	assert.equal(list.find((s) => s.kind === "ch" && s.index === 37)!.name, "");
});

test("シミュレータ: ダンプの経路キーが実機と同じ", () => {
	const sim = buildConsole();
	const cases: Array<[StripKind, number, string]> = [
		["ch", 1, "ch1.dump"],
		["bus", 9, "bus9.dump"],
		["main", 1, "main1.dump"],
	];
	for (const [kind, index, file] of cases) {
		const s = sim.get(stripKeyOf(kind, index))!;
		assert.deepEqual(
			routeKeys(dumpOf(s)),
			routeKeys(read(file)),
			`${kind}${index}`,
		);
	}
});

test("シミュレータ: 値も実機ダンプと一致 (ch1 / bus9 / main1)", () => {
	const sim = buildConsole();
	for (const [kind, index, file] of [
		["ch", 1, "ch1.dump"],
		["bus", 9, "bus9.dump"],
		["main", 1, "main1.dump"],
	] as Array<[StripKind, number, string]>) {
		const simFlat = parseNodeDump(dumpOf(sim.get(stripKeyOf(kind, index))!));
		const real = parseNodeDump(read(file));
		assert.equal(simFlat["name"], real["name"]);
		assert.equal(simFlat["mute"], real["mute"]);
		assert.equal(simFlat["busmode"], real["busmode"]);
		for (const k of Object.keys(routeParams(real))) {
			if (!/\/(lvl|mode)$/.test(k)) continue;
			// 実機は送っていないセンドも on=1 のことがあるので、比べるのはレベルとタップ
			assert.equal(simFlat[k], real[k], `${kind}${index} ${k}`);
		}
	}
});

test("シミュレータ: FW 2.0 と同じく $name / $col に応答しない", () => {
	const sim = buildConsole();
	const ch1 = sim.get(stripKeyOf("ch", 1))!;
	const fw2 = {sourceNames: false};
	assert.equal(leafOf(ch1, "$name", fw2), null);
	assert.equal(leafOf(ch1, "$col", fw2), null);
	assert.deepEqual(leafOf(ch1, "name", fw2), [{type: "s", value: "HS A1"}]);
	assert.deepEqual(childrenOf(ch1, fw2), read("ch1.children").split(" "));
	const fw3 = {sourceNames: true};
	assert.ok(leafOf(ch1, "$name", fw3));
	assert.equal(supportsSourceName(childrenOf(ch1, fw3)), true);
});
