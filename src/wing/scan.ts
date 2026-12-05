import {
	STRIP_COUNT,
	stripKey,
	type ScannedStrip,
	type StripKind,
} from "../shared/types";

/**
 * 全ストリップの名前を一括で読む (レイアウトの取り込み用)。
 * 通信には依存しない部分だけをここに置き、送受信は client.ts が行う。
 *
 * 読むアドレス:
 *   ch / aux        : `/<kind>/<n>/name` と `/<kind>/<n>/$name` (ソース連動名。表示はこちらを優先)
 *   bus / main / mtx: `/<kind>/<n>/name`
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

export const scanRequests = (): ScanRequest[] => {
	const out: ScanRequest[] = [];
	for (const kind of SCAN_KINDS) {
		for (let index = 1; index <= STRIP_COUNT[kind]; index++) {
			const leaves: ScanLeaf[] = hasSourceName(kind)
				? ["name", "$name"]
				: ["name"];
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
