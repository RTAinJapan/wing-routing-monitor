import {
	stripKey,
	type ColumnDef,
	type DestKind,
	type RowDef,
	type ScannedStrip,
	type SourceKind,
	type StripKind,
} from "./types";

/**
 * WING から読んだストリップ名 (ScannedStrip) からレイアウトの行・列を作る。
 * 「まず WING の状態を取り込み、表示名やグループはあとから付ける」ための処理。
 */

/** 出力先 (縦) として取り込む種別と並び順 */
export const ROW_IMPORT_KINDS: DestKind[] = ["main", "bus", "mtx"];
/**
 * 入力 (横) として取り込む種別と並び順。
 * bus は MAIN に送っているものだけ (例: 全マイク → BUS1 `A (LEFT)` → MAIN1〜3)。
 * MAIN の行で ch の直接センドだけを見ると「送っていない」ばかりになるため、
 * 間にあるバスを列に足して「バス → MAIN」を見えるようにする
 */
export const COLUMN_IMPORT_KINDS: SourceKind[] = ["ch", "aux", "bus"];

export type ImportOptions = {
	/**
	 * true なら、同じ種別・番号の既存の行 / 列から表示名とグループを引き継ぐ。
	 * false なら表示名・グループは空 (= WING 上の名前をそのまま表示)。
	 */
	keepLabels: boolean;
};

function importList<T extends RowDef | ColumnDef>(
	scanned: ScannedStrip[],
	kinds: Array<T["kind"]>,
	existing: T[],
	opts: ImportOptions,
	idPrefix: string,
): T[] {
	const prev = new Map<string, T>();
	for (const e of existing) {
		const k = stripKey(e.kind, e.index);
		if (!prev.has(k)) prev.set(k, e);
	}
	const seen = new Set<string>();
	const usedIds = new Set<string>();
	const uniqueId = (want: string) => {
		let id = want;
		for (let n = 2; usedIds.has(id); n++) id = `${want}-${n}`;
		usedIds.add(id);
		return id;
	};

	const out: T[] = [];
	for (const kind of kinds) {
		const named = scanned
			.filter((s) => s.kind === kind && s.name.trim() !== "")
			.sort((a, b) => a.index - b.index);
		for (const s of named) {
			const k = stripKey(kind, s.index);
			if (seen.has(k)) continue;
			seen.add(k);
			const old = opts.keepLabels ? prev.get(k) : undefined;
			out.push({
				id: uniqueId(old?.id ?? `${idPrefix}${kind}${s.index}`),
				kind,
				index: s.index,
				label: old?.label ?? "",
				group: old?.group ?? "",
			} as T);
		}
	}
	return out;
}

/** 名前の付いた main → bus → mtx を番号順に出力先として並べる */
export const importRows = (
	scanned: ScannedStrip[],
	existing: RowDef[],
	opts: ImportOptions,
): RowDef[] => importList(scanned, ROW_IMPORT_KINDS, existing, opts, "r-");

/** 名前の付いた ch → aux → (MAIN に送っている) bus を番号順に入力として並べる */
export const importColumns = (
	scanned: ScannedStrip[],
	existing: ColumnDef[],
	opts: ImportOptions,
): ColumnDef[] =>
	importList(
		scanned.filter((s) => s.kind !== "bus" || (s.toMain?.length ?? 0) > 0),
		COLUMN_IMPORT_KINDS,
		existing,
		opts,
		"c-",
	);

/**
 * 以前のバージョンの既定レイアウト (A卓 / B卓のプリセット)。
 * ch 番号は nodecg 側の卓プリセット既定値、出力先のバス番号は仮置きだったので、
 * 実際の卓 (例: 走者ヘッドセットが BUS9〜16) とずれていることが多い。
 */
const LEGACY_PRESET: Array<[StripKind, number, string]> = [
	["main", 1, "会場PA"],
	["main", 2, "配信"],
	...[1, 2, 3, 4].map((n): [StripKind, number, string] => [
		"bus",
		n,
		`A卓 走者${n}`,
	]),
	...[1, 2, 3, 4].map((n): [StripKind, number, string] => [
		"bus",
		n + 4,
		`B卓 走者${n}`,
	]),
	...[1, 2, 3, 4].map((n): [StripKind, number, string] => [
		"ch",
		n,
		`A走者${n} マイク`,
	]),
	...[1, 2, 3, 4].map((n): [StripKind, number, string] => [
		"ch",
		n + 12,
		`B走者${n} マイク`,
	]),
	["ch", 5, "A解説1 マイク"],
	["ch", 6, "A解説2 マイク"],
	["ch", 17, "B解説1 マイク"],
	["ch", 18, "B解説2 マイク"],
	...[1, 2, 3, 4].map((n): [StripKind, number, string] => [
		"ch",
		n + 24,
		`Aゲーム${n} LR`,
	]),
	...[1, 2, 3, 4].map((n): [StripKind, number, string] => [
		"ch",
		n + 28,
		`Bゲーム${n} LR`,
	]),
	["ch", 33, "観客席マイク"],
];

const LEGACY_KEYS = new Set(
	LEGACY_PRESET.map(([kind, index, label]) => `${kind}:${index}:${label}`),
);

/**
 * レイアウトが以前の既定レイアウトのまま (またはほぼそのまま) か。
 * 旧プリセットと同じ種別・番号・表示名の行 / 列が 6 本以上あれば true。
 */
export const looksLikeLegacyPreset = (layout: {
	rows: RowDef[];
	columns: ColumnDef[];
}): boolean => {
	let hits = 0;
	for (const it of [...layout.rows, ...layout.columns]) {
		if (LEGACY_KEYS.has(`${it.kind}:${it.index}:${it.label}`)) hits++;
	}
	return hits >= 6;
};

/** 表示名が付いていて、WING 上の名前 (分かっているもの) と違う行 / 列の数 */
export const countLabelMismatches = (
	items: Array<RowDef | ColumnDef>,
	wingName: (kind: StripKind, index: number) => string | undefined,
): number =>
	items.filter((it) => {
		const name = wingName(it.kind, it.index);
		return it.label !== "" && !!name && name !== it.label;
	}).length;
