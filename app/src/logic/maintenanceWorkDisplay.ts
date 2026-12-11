/**
 * メンテ記録の同時実施(F-23)の表示文言 — 純粋関数のみ。UI・DBに依存しない。
 * 参照: docs/design/画面設計書.md S-05「種別の複数選択」/ S-06「まとめて記録した作業の表示」
 *       「メンテナンス詳細・編集」/ デザインガイド 5.17.2・5.17.3・5.17.4
 *
 * **データの形は `logic/maintenanceGroup.ts`、文言はここ**という分担
 * (`logic/reminderDisplay.ts` と同じ構え)。件数で文言の形が変わる箇所が多く、
 * 画面に素で書くとテストできない(CLAUDE.md 開発ルール)。
 */

/** 一覧の行1(項目名)の区切り。チップの表示順で連結する(5.17.4) */
export const ITEM_LABEL_SEPARATOR = ' ・ '

// ---------------------------------------------------------------------------
// S-05 / S-06 編集 — 種別チップのカード
// ---------------------------------------------------------------------------

/**
 * 見出し行の右端に出す選択サマリ(5.17.2)。**同じ1行を入れ替える**ので高さは増えない。
 * 項目名は列挙しない(375pxで3項目以上は必ず省略され、省略された要約は確認に使えない)。
 */
export function chipSelectionSummary(selectedCount: number): string {
  return selectedCount === 0 ? '複数選択できます' : `選択中 ${selectedCount}件`
}

/**
 * 折りたたみの展開トグルの文言(5.17.3)。
 * **隠れ件数ではなく総数**を出す(隠れ件数は実測しないと分からないが、総数は必ず正しく書ける)。
 */
export function chipToggleLabel(expanded: boolean, totalCount: number): string {
  return expanded ? '折りたたむ' : `すべての項目を表示(全${totalCount}項目)`
}

/**
 * 費用欄のラベル(§S-05「費用と共有項目の見せ方」)。
 * 2項目以上では「この作業の合計」を明示する(項目ごとに分けて入力させない)。
 * **ラベルの入れ替えだけなので上下の要素は動かない**。
 */
export function costFieldLabel(selectedCount: number): string {
  return selectedCount > 1 ? '費用(この作業の合計)' : '費用'
}

/**
 * 保存ボタン下の案内(§0.2。必須は種別・ODO)。足りていなければ件数を出す。
 * **カード内に赤字は出さない**(画面を開いた瞬間がそのまま0件のため)。
 */
export function maintenanceMissingNote(input: {
  selectedCount: number
  odoFilled: boolean
}): string | null {
  const missing = Number(input.selectedCount === 0) + Number(!input.odoFilled)
  return missing > 0 ? `あと${missing}項目(必須は種別・ODOです)` : null
}

// ---------------------------------------------------------------------------
// トースト(S-05 保存 / S-06 保存・削除)
// ---------------------------------------------------------------------------

/**
 * S-05 保存後のトースト。**項目名は並べない**(3項目以上で必ず破綻し、
 * 件数で文言の形が変わるのを避ける)。何を記録したかは遷移先の S-06 先頭行で確認できる。
 */
export function maintenanceSavedToast(itemCount: number): string {
  return itemCount > 1 ? `${itemCount}項目のメンテ記録を保存しました` : 'メンテ記録を保存しました'
}

/** S-06 編集の保存後のトースト(外した項目があればその件数を出す) */
export function maintenanceUpdatedToast(itemCount: number, removedCount: number): string {
  if (removedCount > 0) return `変更を保存しました(${removedCount}項目を削除)`
  return itemCount > 1 ? `変更を保存しました(${itemCount}項目)` : '変更を保存しました'
}

/** 作業の削除後のトースト(単独記録は現行のまま) */
export function maintenanceDeletedToast(itemCount: number): string {
  return itemCount > 1 ? `作業を削除しました(${itemCount}項目)` : '記録を削除しました'
}

// ---------------------------------------------------------------------------
// 項目を外す(= その項目の記録が消える)ことの伝え方
// ---------------------------------------------------------------------------

/**
 * 外した直後にチップカード直下に出す警告チップ(§0.2。**保存はブロックしない**)。
 *
 * 2つ以上では名前を並べない(警告チップを1〜2行に収めるため)。
 * 名前は保存時のダイアログで全部出す。チップを戻せば警告も消える(null)。
 */
export function removedTargetsWarning(removedLabels: readonly string[]): string | null {
  if (removedLabels.length === 0) return null
  if (removedLabels.length === 1) {
    return `${removedLabels[0]} を外しました。保存すると、この項目の記録が削除されます`
  }
  return `${removedLabels.length}項目を外しました。保存すると、外した項目の記録が削除されます`
}

/**
 * 保存の瞬間に出す確認ダイアログ(**外した項目があるときだけ**)。
 * 記録の削除は取り消せないため、**項目名を全部並べて**最終確認する。
 * `updateWork` 自体は確認なしで削除するので、必ずここを通す。
 */
export function removedTargetsConfirm(removedLabels: readonly string[]): {
  title: string
  body: string
} {
  const count = removedLabels.length
  return {
    title: `${count}項目を削除して保存しますか?`,
    body:
      `外した項目: ${removedLabels.join(ITEM_LABEL_SEPARATOR)}。` +
      `この${count}項目の記録が削除されます。` +
      '残りの項目と実施日・費用・店舗の変更は保存されます',
  }
}

// ---------------------------------------------------------------------------
// 作業ごとの削除(S-06 詳細)
// ---------------------------------------------------------------------------

/** 削除ボタンの文言(グループは件数つき・単独記録は現行のまま) */
export function deleteWorkButtonLabel(itemCount: number): string {
  return itemCount > 1 ? `この作業(${itemCount}項目)を削除する` : 'この記録を削除する'
}

/** 削除確認ダイアログのタイトル(単独記録は現行のまま) */
export function deleteWorkConfirmTitle(itemCount: number): string {
  return itemCount > 1
    ? `この作業(${itemCount}項目)を削除しますか?`
    : 'このメンテ記録を削除しますか?'
}

/**
 * 削除確認ダイアログの末尾に足す一文(グループのみ)。
 * 「何が消えるのか」を取り消せない操作の直前に伝える。
 */
export function deleteWorkConfirmNote(itemCount: number): string | null {
  return itemCount > 1 ? `${itemCount}項目の記録がまとめて削除されます` : null
}

// ---------------------------------------------------------------------------
// 一覧の行(S-06 / S-01)
// ---------------------------------------------------------------------------

/**
 * 一覧の行2の先頭に置く「◯項目」(5.17.4)。**単独記録では出さない**。
 * 行1(項目名の連結)が省略されても件数は必ず読めるようにするための配置。
 */
export function workItemCountLabel(work: { isGroup: boolean; itemCount: number }): string | null {
  return work.isGroup ? `${work.itemCount}項目` : null
}

/**
 * S-06 のリスト下の注記(§S-06)。**グループの行が1つでもあるときだけ出す**
 * (まとめて記録していないユーザーに、画面に無いものの説明を読ませない)。
 */
export const GROUP_ROW_NOTE =
  'まとめて記録した作業は、含まれる項目を並べて1行で表示します。費用は作業全体の合計です'
