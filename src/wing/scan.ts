import {
	STRIP_COUNT,
	stripKey,
	type ScannedStrip,
	type StripKind,
} from "../shared/types";
import type {OscArg} from "./osc";

/**
 * 全ストリップの名前を一括で読む (レイアウトの取り込み用)。
 * 通信には依存しない部分だけをここに置き、送受信は client.ts が行う。
 *
 * 読むアドレス:
 *   ch / aux        : `/<kind>/<n>/name` と、WING が対応していれば `/<kind>/<n>/$name`
 *                     (ソース連動名。表示はこちらを優先)
 *   bus / main / mtx: `/<kind>/<n>/name`
 *
 * 実機 FW 2.0 には `$name` が無く、要求しても応答が返らない。待ち続けないよう、
 * 接続時に `/ch/1` の子一覧で対応を調べ (supportsSourceName)、無ければ `$name` を要求しない。
 */

export type ScanLeaf = "name" | "$name";

export type ScanRequest = {
	kind: StripKind;
	index: number;
	leaf: ScanLeaf;
	address: string;
};

const SCAN_KINDS: StripKind[] = ["ch", "aux", "bus", "main", "mtx"];

/** ソース連動名 $name を持つ種別 */
const hasSourceName = (kind: StripKind) => kind === "ch" || kind === "aux";

/**
 * ノードを引数なしで読んだ応答 (子の名前一覧) を配列にする。子一覧でなければ null。
 * 子一覧は `,ssss…` (子ごとに 1 引数)。念のため空白区切りの 1 文字列も受け付ける。
 * ノードダンプ (`key=value,...` の 1 文字列) とは `=` の有無で区別する。
 */
export const parseChildList = (
	args: ReadonlyArray<OscArg>,
): string[] | null => {
	if (args.length === 0) return null;
	if (!args.every((a) => typeof a === "string")) return null;
	const strs = args as string[];
	if (strs.some((s) => s.includes("="))) return null;
	const list =
		strs.length === 1
			? strs[0]!.trim().split(/\s+/)
			: strs.map((s) => s.trim());
	return list.filter((s) => s !== "");
};

/** `/ch/1` の子一覧から、ソース連動名 `$name` に対応しているか (FW 2.0 は false) */
export const supportsSourceName = (children: string[]): boolean =>
	children.includes("$name");

export type ScanOptions = {
	/** `$name` も読むか。false なら `name` だけ (FW 2.0)。既定 true */
	sourceName?: boolean;
};

export const scanRequests = (opts: ScanOptions = {}): ScanRequest[] => {
	const withSource = opts.sourceName ?? true;
	const out: ScanRequest[] = [];
	for (const kind of SCAN_KINDS) {
		for (let index = 1; index <= STRIP_COUNT[kind]; index++) {
			const leaves: ScanLeaf[] =
				withSource && hasSourceName(kind) ? ["name", "$name"] : ["name"];
			for (const leaf of leaves) {
				out.push({kind, index, leaf, address: `/${kind}/${index}/${leaf}`});
			}
		}
	}
	return out;
};

/** 応答を集めて、全部そろったか・何件届いたかを管理する */
export class NameScan {
	private readonly expected: Set<string>;
	private readonly values = new Map<string, string>();

	constructor(readonly requests: ScanRequest[] = scanRequests()) {
		this.expected = new Set(requests.map((r) => r.address));
	}

	/** OSC 応答 1 件。対象外のアドレスなら false */
	handle(address: string, value: string): boolean {
		if (!this.expected.has(address)) return false;
		this.values.set(address, value);
		return true;
	}

	get received(): number {
		return this.values.size;
	}

	/** まだ応答が無い要求 (取りこぼしの再送用) */
	missing(): ScanRequest[] {
		return this.requests.filter((r) => !this.values.has(r.address));
	}

	get done(): boolean {
		return this.values.size >= this.expected.size;
	}

	/** ストリップごとの名前。応答が 1 つも無かったストリップは含めない */
	result(): ScannedStrip[] {
		const out: ScannedStrip[] = [];
		const seen = new Set<string>();
		for (const r of this.requests) {
			const k = stripKey(r.kind, r.index);
			if (seen.has(k)) continue;
			seen.add(k);
			const base = `/${r.kind}/${r.index}`;
			const name = this.values.get(`${base}/name`);
			const src = hasSourceName(r.kind)
				? this.values.get(`${base}/$name`)
				: undefined;
			if (name === undefined && src === undefined) continue;
			out.push({
				kind: r.kind,
				index: r.index,
				name: (src || name || "").trim(),
			});
		}
		return out;
	}
}
