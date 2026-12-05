import {useState} from "react";
import {importColumns, importRows} from "../../shared/layout-import";
import type {AppConfig, ScannedStrip} from "../../shared/types";
import {saveConfig, scanWing, useAppState} from "../store";

/**
 * 「WING から取り込む」ボタンの共通処理。
 * WING の全ストリップの名前を読み (読み取りのみ)、apply で行・列に変換する。
 */
const useWingScan = () => {
	const status = useAppState((s) => s.status);
	const [running, setRunning] = useState(false);
	const [note, setNote] = useState<{text: string; error: boolean} | null>(null);
	const ready = status?.osc === "ok";
	const notReadyReason = !status?.address
		? "接続タブで WING の IP アドレスを設定して保存すると取り込めます"
		: "WING からの応答を待っています (OSC が OK になると取り込めます)";

	const run = (apply: (found: ScannedStrip[]) => string) => {
		setRunning(true);
		setNote(null);
		scanWing()
			.then((found) => setNote({text: apply(found), error: false}))
			.catch((err: Error) =>
				setNote({text: `取り込めませんでした: ${err.message}`, error: true}),
			)
			.finally(() => setRunning(false));
	};

	return {ready, notReadyReason, running, note, run};
};

const NOTHING_FOUND =
	"名前の付いたストリップが見つかりませんでした。WING でチャンネル / バスに名前を付けるか、手で追加してください。";

/** レイアウトが空のときにメイン画面に出す案内と取り込みボタン */
export const EmptyLayoutHint = ({config}: {config: AppConfig}) => {
	const {ready, notReadyReason, running, note, run} = useWingScan();
	const needRows = config.rows.length === 0;
	const needColumns = config.columns.length === 0;

	const importNow = () =>
		run((found) => {
			const rows = needRows
				? importRows(found, [], {keepLabels: false})
				: config.rows;
			const columns = needColumns
				? importColumns(found, [], {keepLabels: false})
				: config.columns;
			if (rows.length === 0 && columns.length === 0) return NOTHING_FOUND;
			saveConfig({...config, rows, columns});
			return `出力先 ${rows.length} 本・入力 ${columns.length} 本を取り込みました。表示名やグループは「設定」で付けられます。`;
		});

	return (
		<div className='empty-hint empty-import'>
			<p>
				{needRows && needColumns
					? "レイアウトが空です。まず WING から出力先と入力を取り込んでください。"
					: needRows
						? "出力先 (行) がありません。"
						: "入力 (列) がありません。"}
			</p>
			<p className='field-note'>
				名前の付いた MAIN / BUS / MATRIX を出力先 (縦) に、CH / AUX と MAIN
				に送っている BUS を入力 (横) に並べます。WING の設定は変更しません。
			</p>
			<button
				type='button'
				className='primary'
				disabled={!ready || running}
				onClick={importNow}
			>
				{running ? "取り込み中…" : "WING から取り込む"}
			</button>
			{!ready && <p className='field-note'>{notReadyReason}</p>}
			{note && (
				<p className={note.error ? "status-error" : "field-note"}>
					{note.text}
				</p>
			)}
		</div>
	);
};

/** 設定画面の出力先 / 入力タブに出す取り込みボタン */
export function ListImportBar<T>({
	items,
	importer,
	onChange,
	what,
}: {
	items: T[];
	importer: (
		found: ScannedStrip[],
		existing: T[],
		opts: {keepLabels: boolean},
	) => T[];
	onChange: (items: T[]) => void;
	/** 文言用 ("出力先" / "入力") */
	what: string;
}) {
	const {ready, notReadyReason, running, note, run} = useWingScan();
	const [keepLabels, setKeepLabels] = useState(false);

	const importNow = () => {
		if (
			items.length > 0 &&
			!confirm(
				`今の${what} ${items.length} 本を、WING の名前付きストリップで置き換えます。` +
					(keepLabels
						? "同じ種別・番号の表示名とグループは引き継ぎます。"
						: "表示名とグループは空になります。") +
					"よろしいですか? (「保存」を押すまで反映されません)",
			)
		) {
			return;
		}
		run((found) => {
			const next = importer(found, items, {keepLabels});
			if (next.length === 0) return NOTHING_FOUND;
			onChange(next);
			return `${what} ${next.length} 本を取り込みました。「保存」で反映されます。`;
		});
	};

	return (
		<div className='import-bar'>
			<button
				type='button'
				disabled={!ready || running}
				onClick={importNow}
				title={ready ? "" : notReadyReason}
			>
				{running ? "取り込み中…" : "WING から取り込む"}
			</button>
			<label className='check'>
				<input
					type='checkbox'
					checked={keepLabels}
					onChange={(e) => setKeepLabels(e.target.checked)}
				/>
				表示名・グループを引き継ぐ
			</label>
			{!ready && <span className='field-note'>{notReadyReason}</span>}
			{note && (
				<span className={note.error ? "status-error" : "field-note"}>
					{note.text}
				</span>
			)}
		</div>
	);
}
