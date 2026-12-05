import {
	stripKey,
	type ColumnDef,
	type DestKind,
	type RowDef,
	type ScannedStrip,
	type SourceKind,
} from "./types";

/**
 * WING から読んだストリップ名 (ScannedStrip) からレイアウトの行・列を作る。
 * 「まず WING の状態を取り込み、表示名やグループはあとから付ける」ための処理。
 */

/** 出力先 (縦) として取り込む種別と並び順 */
export const ROW_IMPORT_KINDS: DestKind[] = ["main", "bus", "mtx"];
/** 入力 (横) として取り込む種別と並び順。バスは経路確認用なので手で足す */
export const COLUMN_IMPORT_KINDS: SourceKind[] = ["ch", "aux"];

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

/** 名前の付いた ch → aux を番号順に入力として並べる */
export const importColumns = (
	scanned: ScannedStrip[],
	existing: ColumnDef[],
	opts: ImportOptions,
): ColumnDef[] =>
	importList(scanned, COLUMN_IMPORT_KINDS, existing, opts, "c-");
