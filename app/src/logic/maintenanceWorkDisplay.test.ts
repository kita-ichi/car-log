/**
 * メンテ記録の同時実施(F-23)の表示文言のテスト
 * 参照: docs/design/画面設計書.md S-05 / S-06・デザインガイド 5.17
 */
import { describe, expect, it } from 'vitest'
import {
  GROUP_ROW_NOTE,
  chipSelectionSummary,
  chipToggleLabel,
  costFieldLabel,
  deleteWorkButtonLabel,
  deleteWorkConfirmNote,
  deleteWorkConfirmTitle,
  maintenanceDeletedToast,
  maintenanceMissingNote,
  maintenanceSavedToast,
  maintenanceUpdatedToast,
  removedTargetsConfirm,
  removedTargetsWarning,
  workItemCountLabel,
} from './maintenanceWorkDisplay'

describe('chipSelectionSummary(見出し行の右端)', () => {
  it('未選択は「複数選択できます」', () => {
    expect(chipSelectionSummary(0)).toBe('複数選択できます')
  })

  it('1件以上は「選択中 ◯件」(項目名は並べない)', () => {
    expect(chipSelectionSummary(1)).toBe('選択中 1件')
    expect(chipSelectionSummary(3)).toBe('選択中 3件')
  })
})

describe('chipToggleLabel(展開トグル)', () => {
  it('折りたたみ中は総数を出す(隠れ件数ではない)', () => {
    expect(chipToggleLabel(false, 12)).toBe('すべての項目を表示(全12項目)')
    expect(chipToggleLabel(false, 9)).toBe('すべての項目を表示(全9項目)')
  })

  it('展開中は「折りたたむ」', () => {
    expect(chipToggleLabel(true, 12)).toBe('折りたたむ')
  })
})

describe('costFieldLabel(費用ラベル)', () => {
  it('1項目までは「費用」(現行のまま)', () => {
    expect(costFieldLabel(0)).toBe('費用')
    expect(costFieldLabel(1)).toBe('費用')
  })

  it('2項目以上は「費用(この作業の合計)」', () => {
    expect(costFieldLabel(2)).toBe('費用(この作業の合計)')
    expect(costFieldLabel(5)).toBe('費用(この作業の合計)')
  })
})

describe('maintenanceMissingNote(保存ボタン下の案内)', () => {
  it('種別0件・ODO未入力で2項目', () => {
    expect(maintenanceMissingNote({ selectedCount: 0, odoFilled: false })).toBe(
      'あと2項目(必須は種別・ODOです)',
    )
  })

  it('片方だけ足りないときは1項目(文言の形は変えない)', () => {
    expect(maintenanceMissingNote({ selectedCount: 0, odoFilled: true })).toBe(
      'あと1項目(必須は種別・ODOです)',
    )
    expect(maintenanceMissingNote({ selectedCount: 2, odoFilled: false })).toBe(
      'あと1項目(必須は種別・ODOです)',
    )
  })

  it('両方そろえば出さない', () => {
    expect(maintenanceMissingNote({ selectedCount: 1, odoFilled: true })).toBeNull()
    expect(maintenanceMissingNote({ selectedCount: 4, odoFilled: true })).toBeNull()
  })
})

describe('maintenanceSavedToast(S-05 保存)', () => {
  it('1項目は現行のまま', () => {
    expect(maintenanceSavedToast(1)).toBe('メンテ記録を保存しました')
  })

  it('2項目以上は件数を出す(項目名は並べない)', () => {
    expect(maintenanceSavedToast(2)).toBe('2項目のメンテ記録を保存しました')
    expect(maintenanceSavedToast(3)).toBe('3項目のメンテ記録を保存しました')
  })
})

describe('maintenanceUpdatedToast(S-06 保存)', () => {
  it('単独記録は現行のまま', () => {
    expect(maintenanceUpdatedToast(1, 0)).toBe('変更を保存しました')
  })

  it('グループで項目の増減がなければ件数を出す', () => {
    expect(maintenanceUpdatedToast(3, 0)).toBe('変更を保存しました(3項目)')
  })

  it('項目を外したら削除した件数を出す(残った件数ではない)', () => {
    expect(maintenanceUpdatedToast(2, 1)).toBe('変更を保存しました(1項目を削除)')
    expect(maintenanceUpdatedToast(1, 2)).toBe('変更を保存しました(2項目を削除)')
  })
})

describe('maintenanceDeletedToast(削除)', () => {
  it('単独記録は現行のまま', () => {
    expect(maintenanceDeletedToast(1)).toBe('記録を削除しました')
  })

  it('グループは件数つき', () => {
    expect(maintenanceDeletedToast(3)).toBe('作業を削除しました(3項目)')
  })
})

describe('removedTargetsWarning(外した直後の警告チップ)', () => {
  it('外していなければ出さない(チップを戻せば消える)', () => {
    expect(removedTargetsWarning([])).toBeNull()
  })

  it('1項目は名前を出す', () => {
    expect(removedTargetsWarning(['ドライブベルト'])).toBe(
      'ドライブベルト を外しました。保存すると、この項目の記録が削除されます',
    )
  })

  it('2項目以上は名前を並べない(1〜2行に収める)', () => {
    expect(removedTargetsWarning(['ドライブベルト', 'クラッチ'])).toBe(
      '2項目を外しました。保存すると、外した項目の記録が削除されます',
    )
    expect(removedTargetsWarning(['a', 'b', 'c'])).toBe(
      '3項目を外しました。保存すると、外した項目の記録が削除されます',
    )
  })
})

describe('removedTargetsConfirm(保存時の確認ダイアログ)', () => {
  it('項目名を全部並べる(取り消せない削除の直前)', () => {
    expect(removedTargetsConfirm(['ドライブベルト', 'クラッチ'])).toEqual({
      title: '2項目を削除して保存しますか?',
      body:
        '外した項目: ドライブベルト ・ クラッチ。この2項目の記録が削除されます。' +
        '残りの項目と実施日・費用・店舗の変更は保存されます',
    })
  })

  it('1項目でも文言の形は変えない', () => {
    const { title, body } = removedTargetsConfirm(['ドライブベルト'])
    expect(title).toBe('1項目を削除して保存しますか?')
    expect(body).toContain('外した項目: ドライブベルト。')
    expect(body).toContain('この1項目の記録が削除されます')
  })
})

describe('deleteWorkButtonLabel / deleteWorkConfirmTitle / deleteWorkConfirmNote', () => {
  it('単独記録は現行の文言のまま', () => {
    expect(deleteWorkButtonLabel(1)).toBe('この記録を削除する')
    expect(deleteWorkConfirmTitle(1)).toBe('このメンテ記録を削除しますか?')
    expect(deleteWorkConfirmNote(1)).toBeNull()
  })

  it('グループは件数を出し、まとめて消えることを伝える', () => {
    expect(deleteWorkButtonLabel(3)).toBe('この作業(3項目)を削除する')
    expect(deleteWorkConfirmTitle(3)).toBe('この作業(3項目)を削除しますか?')
    expect(deleteWorkConfirmNote(3)).toBe('3項目の記録がまとめて削除されます')
  })
})

describe('workItemCountLabel(一覧の行2の先頭)', () => {
  it('グループは「◯項目」', () => {
    expect(workItemCountLabel({ isGroup: true, itemCount: 3 })).toBe('3項目')
  })

  it('単独記録では出さない', () => {
    expect(workItemCountLabel({ isGroup: false, itemCount: 1 })).toBeNull()
  })

  it('groupId を持つ1件だけの状態も単独記録として扱う(申し送り#6)', () => {
    // isGroup は「2項目以上か」。インポートで groupId が残った1件は false になる
    expect(workItemCountLabel({ isGroup: false, itemCount: 1 })).toBeNull()
  })
})

describe('GROUP_ROW_NOTE(リスト下の注記)', () => {
  it('費用が作業全体の合計であることを伝える', () => {
    expect(GROUP_ROW_NOTE).toContain('1行で表示します')
    expect(GROUP_ROW_NOTE).toContain('費用は作業全体の合計です')
  })
})
