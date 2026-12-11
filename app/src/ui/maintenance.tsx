/**
 * メンテ記録の同時実施(F-23)の共通UI部品
 *  - `MaintenanceTypePicker`: 種別チップのカード(S-05 / S-06 詳細・編集)
 *  - `MaintenanceWorkRow`: まとめて記録した作業の履歴行(S-06 / S-01)
 *
 * 参照: docs/design/デザインガイド.md 5.17 /
 *       docs/design/画面設計書.md S-05「種別の複数選択」「種別チップ一覧の折りたたみ」/
 *       S-06「まとめて記録した作業(グループ)の表示」
 *
 * ===== 種別チップのカード =====
 *
 * 守っている3つの大原則(5.17):
 *  1. **選択でチップの幅を変えない** — 非選択でも16pxのチェックスロットを確保する。
 *     選択時だけチェックを足すと幅が約20px広がって `flex-wrap` の折り返しが変わり、
 *     連続タップ中に**次に押すチップが指の下で動く**(誤記録に直結する)
 *  2. **選択を隠さない** — 選択がある状態で開く画面は展開して描く(呼び出し側が `expanded` の初期値で指定)
 *  3. **高さを増やさない** — 件数と展開トグルは既存の行(見出し行・固定フッタ行)に載せる
 *
 * 折りたたみは**実測した高さ**で判定する(件数では判定しない。申し送り#9)。
 * `max-height` + `overflow: hidden` はチップの配置を変えないため、展開中でも
 * 同じ実測値から「畳んだら隠れるチップ」が分かる(= 展開中もトグルを出せる)。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MaintenanceItem, MaintenanceRecord, MaintenanceType } from '../types/models'
import {
  TYPEGRID_CLAMP_HEIGHT,
  clampedOutChipKeys,
  splitMaintenanceChips,
  type ChipBox,
  type MaintenanceChip,
} from '../logic/maintenanceChips'
import {
  matchesMaintenanceTypes,
  workItemLabels,
  type MaintenanceWork,
} from '../logic/maintenanceGroup'
import {
  ITEM_LABEL_SEPARATOR,
  chipSelectionSummary,
  chipToggleLabel,
  workItemCountLabel,
} from '../logic/maintenanceWorkDisplay'
import { CheckIcon, ChevronRightIcon } from './icons'
import { fmtDateFull, fmtKm, fmtYen } from './format'

/** 見出しと `aria-labelledby` を結ぶID(1画面に1枚しか出ないカード) */
const HEADING_ID = 'maint-type-heading'

/**
 * クランプ高を CSS トークン `--typegrid-clamp`(5.17.3)から読む。
 * **判定とCSSで同じ値を使う**ための一本化で、読めなければロジック側の既定値に落とす。
 */
function clampHeightOf(element: HTMLElement): number {
  const token = getComputedStyle(element).getPropertyValue('--typegrid-clamp')
  const value = Number.parseFloat(token)
  return Number.isFinite(value) && value > 0 ? value : TYPEGRID_CLAMP_HEIGHT
}

function TypeChip({
  chip,
  selected,
  /** 折りたたみで隠れている(キーボード・読み上げの到達対象から外す) */
  hidden,
  onToggle,
  chipRef,
}: {
  chip: MaintenanceChip
  selected: boolean
  hidden?: boolean
  onToggle: (chip: MaintenanceChip) => void
  chipRef?: (element: HTMLButtonElement | null) => void
}) {
  return (
    <button
      ref={chipRef}
      type="button"
      className={`chip ms${selected ? ' active' : ''}`}
      /* 複数選択はトグル。地色の反転だけに頼らず**チェックの形**でも選択を示す(WCAG 1.4.1) */
      aria-pressed={selected}
      inert={hidden}
      onClick={() => onToggle(chip)}
    >
      {/* 非選択でも16pxの枠だけ確保する(幅を変えないため。5.17.1) */}
      <span className="ck" aria-hidden="true">
        {selected && <CheckIcon size={16} />}
      </span>
      {chip.label}
    </button>
  )
}

export function MaintenanceTypePicker({
  chips,
  selectedKeys,
  onToggle,
  expanded,
  onExpandedChange,
}: {
  /** 表示順のチップ(既定8種 → 追加項目 →「その他」)。「その他」は固定フッタ行に出す */
  chips: MaintenanceChip[]
  selectedKeys: ReadonlySet<string>
  onToggle: (chip: MaintenanceChip) => void
  /** 折りたたみを開いているか(その画面を開いている間だけ保持する) */
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}) {
  const { grid, other } = splitMaintenanceChips(chips)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const chipElements = useRef(new Map<string, HTMLButtonElement>())
  /** 畳んだときに隠れるチップのキー(**実測**。件数では判定しない) */
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([])

  const measure = useCallback(() => {
    const gridElement = gridRef.current
    if (!gridElement) return
    const origin = gridElement.getBoundingClientRect().top
    const boxes: ChipBox[] = []
    for (const chip of grid) {
      const element = chipElements.current.get(chip.key)
      if (!element) continue
      const box = element.getBoundingClientRect()
      // クランプはチップの配置を変えないため、展開中でも同じ値が取れる
      boxes.push({ key: chip.key, top: box.top - origin, height: box.height })
    }
    const next = clampedOutChipKeys(boxes, clampHeightOf(gridElement))
    setHiddenKeys((prev) =>
      prev.length === next.length && prev.every((key, i) => key === next[i]) ? prev : next,
    )
  }, [grid])

  // チップの増減(車両の切り替え・編集画面での復活)で測り直す
  useLayoutEffect(() => {
    measure()
  }, [measure])

  // 画面幅が変わると折り返しが変わる(クランプ中もグリッドの幅変化は観測できる)
  useEffect(() => {
    const gridElement = gridRef.current
    if (!gridElement || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(gridElement)
    return () => observer.disconnect()
  }, [measure])

  const registerChip = (key: string) => (element: HTMLButtonElement | null) => {
    if (element) chipElements.current.set(key, element)
    else chipElements.current.delete(key)
  }

  const clamped = !expanded
  const hidden = new Set(hiddenKeys)

  return (
    <div className="card card-pad">
      <div className="typegrid-head">
        <h2 className="card-h" id={HEADING_ID}>
          種別 <span style={{ color: 'var(--c-danger)' }}>*</span>
        </h2>
        {/* 未選択は説明・1件以上は結果。**同じ1行を入れ替える**ので高さは増えない(5.17.2) */}
        <span className={`typegrid-count${selectedKeys.size > 0 ? ' on' : ''}`}>
          {chipSelectionSummary(selectedKeys.size)}
        </span>
      </div>

      <div
        ref={gridRef}
        className={`typegrid${clamped ? ' clamped' : ''}`}
        role="group"
        aria-labelledby={HEADING_ID}
      >
        {grid.map((chip) => (
          <TypeChip
            key={chip.key}
            chip={chip}
            selected={selectedKeys.has(chip.key)}
            hidden={clamped && hidden.has(chip.key)}
            onToggle={onToggle}
            chipRef={registerChip(chip.key)}
          />
        ))}
      </div>

      {/* 固定フッタ行(44px・常に出す)。「その他」の位置がチップ総数によらず変わらない */}
      <div className="typegrid-foot">
        {other && (
          <TypeChip chip={other} selected={selectedKeys.has(other.key)} onToggle={onToggle} />
        )}
        {hiddenKeys.length > 0 && (
          <button
            type="button"
            className="link typegrid-toggle"
            aria-expanded={expanded}
            onClick={() => onExpandedChange(!expanded)}
          >
            {chipToggleLabel(expanded, chips.length)}
          </button>
        )}
      </div>
    </div>
  )
}

/* ===== まとめて記録した作業の履歴行(GroupRow 5.17.4)— S-06 / S-01 ===== */

/**
 * 作業1件の行。**1グループ = 1行**に畳む(申し送り#8・#15)。
 *
 * - 行1: 項目名を「 ・ 」で連結(チップの表示順)。幅に収まらなければ後ろを省略する。
 *   絞り込み中は**該当する項目名だけ濃く**描く(行の中身自体は絞り込みで変えない)
 * - 行2: 「◯項目 ・ 日付 ・ ODO ・ 店舗」。**件数は先頭固定**で、単独記録では出さない
 * - 右端: **作業全体の合計費用を1つだけ**(`work.cost`。レコードの cost を素で足さない)
 */
export function MaintenanceWorkRow({
  work,
  items,
  filterTypes,
  onClick,
  showChevron = true,
}: {
  work: MaintenanceWork<MaintenanceRecord>
  /** 項目名の解決用(**アーカイブ済みも含めて**渡す) */
  items: readonly MaintenanceItem[]
  /** 絞り込み中の区分(null・省略 = すべて)。該当しない項目名を淡く描く */
  filterTypes?: MaintenanceType[] | null
  onClick: () => void
  /** ホーム(S-01)の直近メンテはシェブロンを出さない(現行の見た目を保つ) */
  showChevron?: boolean
}) {
  const labels = workItemLabels(work, items)
  const countLabel = workItemCountLabel(work)
  const narrowed = (filterTypes ?? null) !== null && work.isGroup

  return (
    <button className="row" onClick={onClick}>
      <div className="grow">
        <div className="worktitle">
          {labels.map((label, index) => {
            const record = work.records[index]
            const dim = narrowed && !matchesMaintenanceTypes(record, filterTypes ?? null)
            return (
              <span key={record.id} className={dim ? 'off' : undefined}>
                {index > 0 ? ITEM_LABEL_SEPARATOR : ''}
                {label}
              </span>
            )
          })}
        </div>
        <div className="sub num worksub">
          {[countLabel, fmtDateFull(work.date), `${fmtKm(work.odo)} km`, work.shopName]
            .filter(Boolean)
            .join(ITEM_LABEL_SEPARATOR)}
        </div>
      </div>
      <div className="num" style={{ fontWeight: 700 }}>
        {fmtYen(work.cost)}
      </div>
      {showChevron && <ChevronRightIcon size={18} className="chev" />}
    </button>
  )
}
