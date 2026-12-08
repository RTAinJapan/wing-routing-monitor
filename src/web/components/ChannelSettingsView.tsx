import {memo, useMemo} from "react";
import {
	SETTING_FIELDS,
	markOutliers,
	nameFamily,
	type ChannelSettings,
} from "../../shared/channel-settings";
import {isEffectivelyMuted} from "../../shared/routing";
import {
	stripKey,
	type AppConfig,
	type ColumnDef,
	type StripState,
} from "../../shared/types";
import {faderText, wingColor} from "./widgets";

/**
 * チャンネル設定ビュー: 入力 (横) に並べた ch / aux の入力まわりの設定を一覧にする。
 * 同じ系統 (レイアウトのグループ、無ければ名前から番号を除いたもの) の多数派と違う値を黄色にして、
 * 現場の調整で少しずつずれていった設定に気づけるようにする。WING には書き込まない。
 */

type Row = {
	col: ColumnDef;
	strip: StripState | undefined;
	label: string;
	settings: ChannelSettings | null;
};

type Family = {
	name: string;
	rows: Row[];
	/** fieldId → 行ごとの「多数派と違う」 */
	outliers: Record<string, boolean[]>;
	majority: Record<string, string | null>;
};

const buildFamilies = (
	columns: ColumnDef[],
	strips: Record<string, StripState>,
): Family[] => {
	const map = new Map<string, Row[]>();
	for (const col of columns) {
		if (col.kind !== "ch" && col.kind !== "aux") continue;
		const strip = strips[stripKey(col.kind, col.index)];
		const label =
			col.label || strip?.name || `${col.kind.toUpperCase()}${col.index}`;
		const family = col.group || nameFamily(strip?.name || label);
		const rows = map.get(family) ?? [];
		rows.push({col, strip, label, settings: strip?.settings ?? null});
		map.set(family, rows);
	}
	return [...map].map(([name, rows]) => {
		const outliers: Record<string, boolean[]> = {};
		const majority: Record<string, string | null> = {};
		for (const f of SETTING_FIELDS) {
			const r = markOutliers(
				rows.map((row) => (row.settings ? f.value(row.settings) : null)),
			);
			outliers[f.id] = r.outlier;
			majority[f.id] = r.majority;
		}
		return {name, rows, outliers, majority};
	});
};

export const ChannelSettingsView = ({
	config,
	strips,
}: {
	config: AppConfig;
	strips: Record<string, StripState>;
}) => {
	const families = useMemo(
		() => buildFamilies(config.columns, strips),
		[config.columns, strips],
	);
	const total = families.reduce(
		(n, fam) =>
			n +
			Object.values(fam.outliers).reduce(
				(m, list) => m + list.filter(Boolean).length,
				0,
			),
		0,
	);

	if (families.length === 0) {
		return (
			<p className='empty-hint'>
				入力 (横) に CH / AUX がありません。設定の「入力 (横)」タブで「WING
				から取り込む」を押してください。
			</p>
		);
	}

	return (
		<div className='chset-scroll'>
			<p className={total > 0 ? "chset-summary warn" : "chset-summary"}>
				{total > 0
					? `同じ系統の多くのチャンネルと違う設定が ${total} か所あります (黄色)。意図した設定か確かめてください。`
					: "同じ系統のチャンネルどうしで、設定の食い違いは見つかっていません。"}
				<span className='chset-note'>
					系統 = 設定のグループ、無ければ名前から末尾の番号を除いたもの (例: HS
					A1 → HS)。WING の設定は変更しません。
				</span>
			</p>
			<table className='chset'>
				<thead>
					<tr>
						<th className='chset-name'>チャンネル</th>
						<th title='チャンネルにつながっている入力ソース'>入力元</th>
						{SETTING_FIELDS.map((f) => (
							<th key={f.id} title={f.help}>
								{f.label}
							</th>
						))}
						<th title='DCA 込みのフェーダー'>フェーダー</th>
						<th>ミュート</th>
					</tr>
				</thead>
				{families.map((fam) => (
					<FamilyRows key={fam.name} fam={fam} />
				))}
			</table>
		</div>
	);
};

const FamilyRows = memo(function FamilyRows({fam}: {fam: Family}) {
	return (
		<tbody>
			<tr className='chset-family'>
				<th colSpan={SETTING_FIELDS.length + 4}>
					{fam.name}
					<span className='chset-count'>{fam.rows.length} ch</span>
				</th>
			</tr>
			{fam.rows.map((row, i) => (
				<tr key={row.col.id}>
					<th className='chset-name'>
						<span
							className='strip-color-v'
							style={{background: wingColor(row.strip?.color)}}
						/>
						<span className='chset-label'>{row.label}</span>
						<span className='chset-sub'>
							{row.col.kind.toUpperCase()}
							{row.col.index}
						</span>
					</th>
					<td className='chset-src'>
						{row.settings?.source
							? `${row.settings.source.grp} ${row.settings.source.in}`
							: row.settings
								? "なし"
								: "…"}
					</td>
					{SETTING_FIELDS.map((f) => {
						const value = row.settings ? f.value(row.settings) : undefined;
						const dev = fam.outliers[f.id]?.[i] ?? false;
						const off = value === "OFF" || value === "なし";
						return (
							<td
								key={f.id}
								className={`${dev ? "dev" : ""} ${off ? "off" : ""}`}
								title={
									dev
										? `同じ系統「${fam.name}」の多く: ${fam.majority[f.id]}`
										: value === null
											? "WING から読めていません"
											: undefined
								}
							>
								{value === undefined ? "…" : (value ?? "—")}
							</td>
						);
					})}
					<td>{faderText(row.strip)}</td>
					<td className={isEffectivelyMuted(row.strip) ? "chset-muted" : "off"}>
						{isEffectivelyMuted(row.strip) ? "MUTE" : "—"}
					</td>
				</tr>
			))}
		</tbody>
	);
});
