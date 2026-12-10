import {memo, useMemo} from "react";
import {
	SETTING_FIELDS,
	faderLabel,
	markOutliers,
	nameFamily,
	sourceLabel,
	type ChannelSettings,
} from "../../shared/channel-settings";
import {formatDb, isEffectivelyMuted} from "../../shared/routing";
import {
	stripKey,
	type AppConfig,
	type ColumnDef,
	type StripState,
} from "../../shared/types";
import {StereoBadge, wingColor} from "./widgets";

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
				rows.map((row) =>
					row.settings ? (f.compare ?? f.value)(row.settings) : null,
				),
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
			<p className='chset-note'>
				黄色 = 同じ系統 (グループ、無ければ名前から末尾の番号を除いたもの)
				の多くと違う値。マウスを乗せると多くのチャンネルの値が出ます。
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
						<th title='卓のフェーダー位置。DCA で変わっているときは括弧内に DCA 込みの値'>
							フェーダー
						</th>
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
						{row.settings ? sourceLabel(row.settings) : "…"}
						{row.settings && <StereoBadge settings={row.settings} />}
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
										? `同じ系統「${fam.name}」の多く: ${fam.majority[f.id]}${
												f.compare ? " (実際の極性)" : ""
											}`
										: ((row.settings && f.note?.(row.settings)) ??
											(value === null ? "WING から読めていません" : undefined))
								}
							>
								{value === undefined ? "…" : (value ?? "—")}
							</td>
						);
					})}
					<td>
						{row.strip
							? faderLabel(row.strip.fader, row.strip.effFader, formatDb)
							: "?"}
					</td>
					<td className={isEffectivelyMuted(row.strip) ? "chset-muted" : "off"}>
						{isEffectivelyMuted(row.strip) ? "MUTE" : "—"}
					</td>
				</tr>
			))}
		</tbody>
	);
});
