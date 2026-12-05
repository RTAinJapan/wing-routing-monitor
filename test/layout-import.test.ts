import {test} from "node:test";
import assert from "node:assert/strict";
import {NameScan, scanRequests} from "../src/wing/scan";
import {importColumns, importRows} from "../src/shared/layout-import";
import {createDefaultConfig} from "../src/shared/config";
import type {ColumnDef, RowDef, ScannedStrip} from "../src/shared/types";

test("scanRequests: 全ストリップの name と ch/aux の $name、bus の MAIN 送りを読む", () => {
	const reqs = scanRequests();
	// ch 40 + aux 8 は name と $name、bus 16 + main 4 + mtx 8 は name、
	// bus 16 はさらに main 1〜4 の on / lvl
	assert.equal(reqs.length, (40 + 8) * 2 + 16 + 4 + 8 + 16 * 4 * 2);
	const addrs = reqs.map((r) => r.address);
	assert.ok(addrs.includes("/ch/1/name"));
	assert.ok(addrs.includes("/ch/40/$name"));
	assert.ok(addrs.includes("/aux/8/$name"));
	assert.ok(addrs.includes("/bus/16/name"));
	assert.ok(addrs.includes("/main/4/name"));
	assert.ok(addrs.includes("/mtx/8/name"));
	assert.ok(!addrs.includes("/bus/1/$name"), "$name は ch / aux のみ");
	assert.ok(addrs.includes("/bus/1/main/1/on"));
	assert.ok(addrs.includes("/bus/16/main/4/lvl"));
	assert.ok(!addrs.includes("/ch/1/main/1/on"), "MAIN 送りは bus のみ");
	assert.equal(new Set(addrs).size, addrs.length, "重複しない");
	assert.equal(
		scanRequests({busMainSends: false}).length,
		(40 + 8) * 2 + 16 + 4 + 8,
	);
});

test("NameScan: bus の toMain は on=1 かつ lvl が -oo でない MAIN", () => {
	const scan = new NameScan(
		scanRequests({sourceName: false}).filter(
			(r) => r.kind === "bus" && r.index <= 2,
		),
	);
	// 値は oscValueString の形 (,sfi / ,sff の実値)
	const values: Record<string, string> = {
		"/bus/1/name": "A (LEFT)",
		"/bus/1/main/1/on": "1",
		"/bus/1/main/1/lvl": "0",
		"/bus/1/main/2/on": "1",
		"/bus/1/main/2/lvl": "-144", // -oo
		"/bus/1/main/3/on": "0",
		"/bus/1/main/3/lvl": "0", // on=0 は送っていない
		"/bus/1/main/4/on": "1",
		"/bus/1/main/4/lvl": "-6.5",
		"/bus/2/name": "HS A1",
	};
	for (const r of scan.requests)
		scan.handle(r.address, values[r.address] ?? "0");
	assert.equal(scan.done, true);
	assert.deepEqual(scan.result(), [
		{kind: "bus", index: 1, name: "A (LEFT)", toMain: [1, 4]},
		{kind: "bus", index: 2, name: "HS A1", toMain: []},
	]);
});

test("NameScan: ch / aux は $name を優先し、無ければ name", () => {
	const scan = new NameScan(
		scanRequests({busMainSends: false}).filter(
			(r) =>
				(r.kind === "ch" && r.index <= 3) || (r.kind === "bus" && r.index <= 2),
		),
	);
	assert.equal(scan.done, false);
	scan.handle("/ch/1/name", "");
	scan.handle("/ch/1/$name", "HS A1");
	scan.handle("/ch/2/name", "MIC A5");
	scan.handle("/ch/2/$name", "");
	scan.handle("/ch/3/name", "");
	scan.handle("/ch/3/$name", "");
	scan.handle("/bus/1/name", " MON A1 ");
	assert.equal(scan.handle("/ch/9/name", "x"), false, "要求していないアドレス");
	assert.equal(scan.done, false);
	assert.deepEqual(
		scan.missing().map((r) => r.address),
		["/bus/2/name"],
	);
	scan.handle("/bus/2/name", "");
	assert.equal(scan.done, true);
	assert.deepEqual(scan.result(), [
		{kind: "ch", index: 1, name: "HS A1"},
		{kind: "ch", index: 2, name: "MIC A5"},
		{kind: "ch", index: 3, name: ""},
		{kind: "bus", index: 1, name: "MON A1"},
		{kind: "bus", index: 2, name: ""},
	]);
});

test("NameScan: 応答が無かったストリップは結果に含めない", () => {
	const scan = new NameScan();
	scan.handle("/main/1/name", "PA");
	assert.deepEqual(scan.result(), [{kind: "main", index: 1, name: "PA"}]);
});

const scanned: ScannedStrip[] = [
	{kind: "ch", index: 2, name: "HS A2"},
	{kind: "ch", index: 1, name: "HS A1"},
	{kind: "ch", index: 3, name: ""},
	{kind: "aux", index: 1, name: "USB"},
	{kind: "bus", index: 3, name: "MON A1"},
	{kind: "bus", index: 4, name: "  "},
	{kind: "main", index: 1, name: "PA"},
	{kind: "mtx", index: 1, name: "LOBBY"},
];

test("importRows / importColumns: 名前の付いたストリップを種別・番号順に並べる", () => {
	const rows = importRows(scanned, [], {keepLabels: false});
	assert.deepEqual(
		rows.map((r) => `${r.kind}${r.index}`),
		["main1", "bus3", "mtx1"],
	);
	assert.ok(rows.every((r) => r.label === "" && r.group === ""));
	const cols = importColumns(scanned, [], {keepLabels: false});
	assert.deepEqual(
		cols.map((c) => `${c.kind}${c.index}`),
		["ch1", "ch2", "aux1"],
		"名前が空 (空白のみ含む) のものは入れない。MAIN に送っていない bus は入力に入れない",
	);
	assert.equal(new Set(cols.map((c) => c.id)).size, cols.length);
});

test("importColumns: MAIN に送っている名前付きの bus は入力の最後に入る", () => {
	const cols = importColumns(
		[
			{kind: "bus", index: 2, name: "B (RIGHT)", toMain: [1, 2, 3]},
			{kind: "bus", index: 1, name: "A (LEFT)", toMain: [1]},
			{kind: "bus", index: 9, name: "HS A1", toMain: []},
			{kind: "bus", index: 7, name: "", toMain: [1]},
			{kind: "ch", index: 1, name: "HS A1"},
		],
		[],
		{keepLabels: false},
	);
	assert.deepEqual(
		cols.map((c) => `${c.kind}${c.index}`),
		["ch1", "bus1", "bus2"],
		"名前の無い bus と MAIN に送っていない bus は入れない",
	);
});

test("importColumns: keepLabels で既存の表示名・グループを引き継ぐ", () => {
	const existing: ColumnDef[] = [
		{id: "c-x", kind: "ch", index: 2, label: "A走者2", group: "A卓"},
		{id: "c-ch1", kind: "ch", index: 9, label: "別の ch", group: ""},
	];
	const kept = importColumns(scanned, existing, {keepLabels: true});
	assert.deepEqual(
		kept.map((c) => [c.id, c.kind, c.index, c.label, c.group]),
		[
			["c-ch1", "ch", 1, "", ""],
			["c-x", "ch", 2, "A走者2", "A卓"],
			["c-aux1", "aux", 1, "", ""],
		],
	);
	const fresh = importColumns(scanned, existing, {keepLabels: false});
	assert.ok(fresh.every((c) => c.label === "" && c.group === ""));
});

test("importRows: 引き継いだ id と新しい id が衝突しない", () => {
	const existing: RowDef[] = [
		// id は main1 由来だが番号を変えて bus3 になっている
		{id: "r-main1", kind: "bus", index: 3, label: "A卓モニター", group: ""},
	];
	const rows = importRows(scanned, existing, {keepLabels: true});
	const ids = rows.map((r) => r.id);
	assert.equal(new Set(ids).size, ids.length);
	assert.equal(rows.find((r) => r.kind === "bus")!.label, "A卓モニター");
});

test("createDefaultConfig: レイアウトは空で始める (WING から取り込む)", () => {
	const def = createDefaultConfig();
	assert.deepEqual(def.rows, []);
	assert.deepEqual(def.columns, []);
});
