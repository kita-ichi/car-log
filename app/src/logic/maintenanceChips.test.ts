/**
 * S-05 種別チップの構成のテスト(F-12)
 * 参照: docs/design/画面設計書.md S-05「種別チップの構成」
 */
import { describe, expect, it } from 'vitest'
import {
  MAINTENANCE_CHIP_LIMIT,
  OTHER_CHIP_KEY,
  isChipAvailable,
  maintenanceChips,
  visibleMaintenanceChips,
} from './maintenanceChips'

const item = (id: string, name: string) => ({ id, name })

describe('maintenanceChips(並び順)', () => {
  it('既定8種 → 追加項目(追加順)→「その他」の順で並ぶ', () => {
    const chips = maintenanceChips([item('a', 'ベルト交換'), item('b', 'ブレーキパッド')])
    expect(chips.map((c) => c.label)).toEqual([
      'オイル交換',
      'オイルフィルタ',
      'タイヤ交換',
      'タイヤローテーション',
      '車検',
      '法定点検',
      'バッテリー交換',
      'ワイパー交換',
      'ベルト交換',
      'ブレーキパッド',
      'その他',
    ])
  })

  it('追加項目が無くても既定8種+その他=9個になる', () => {
    expect(maintenanceChips()).toHaveLength(9)
    expect(maintenanceChips([]).at(-1)?.key).toBe(OTHER_CHIP_KEY)
  })

  it('追加項目は type=other + customItemId を持つ(リセットの突き合わせキー)', () => {
    const chips = maintenanceChips([item('item-1', 'ベルト交換')])
    const belt = chips.find((c) => c.label === 'ベルト交換')!
    expect(belt.type).toBe('other')
    expect(belt.customItemId).toBe('item-1')
    expect(belt.key).toBe('custom:item-1')
  })

  it('分類なしの「その他」は customItemId を持たない', () => {
    const other = maintenanceChips().at(-1)!
    expect(other.type).toBe('other')
    expect(other.customItemId).toBeUndefined()
    expect(other.key).toBe('builtin:other')
  })

  it('既定チップのキーは種別で決まる(改名の影響を受けない)', () => {
    expect(maintenanceChips()[0].key).toBe('builtin:oil_change')
  })
})

describe('visibleMaintenanceChips(16個を超えたら畳む)', () => {
  const items = (count: number) =>
    Array.from({ length: count }, (_, i) => item(`i${i}`, `項目${i}`))

  it('上限以下なら全部出す', () => {
    // 既定8 + 追加7 + その他 = 16
    const chips = maintenanceChips(items(7))
    expect(chips).toHaveLength(MAINTENANCE_CHIP_LIMIT)
    const result = visibleMaintenanceChips(chips)
    expect(result.visible).toHaveLength(16)
    expect(result.hiddenCount).toBe(0)
  })

  it('上限を超えたら「その他」と展開チップの枠を残して畳む', () => {
    // 既定8 + 追加10 + その他 = 19
    const chips = maintenanceChips(items(10))
    const result = visibleMaintenanceChips(chips)
    // 14件 + その他 = 15(+ 展開チップで16枠)
    expect(result.visible).toHaveLength(15)
    expect(result.hiddenCount).toBe(4)
    expect(result.visible.at(-1)?.key).toBe(OTHER_CHIP_KEY)
  })

  it('折りたたみ中も「その他」は必ず出す', () => {
    const chips = maintenanceChips(items(30))
    const result = visibleMaintenanceChips(chips)
    expect(result.visible.some((c) => c.key === OTHER_CHIP_KEY)).toBe(true)
    expect(result.hiddenCount).toBe(38 - 14) // 既定8+追加30=38件のうち14件を表示
  })

  it('expanded なら全部出す', () => {
    const chips = maintenanceChips(items(10))
    const result = visibleMaintenanceChips(chips, { expanded: true })
    expect(result.visible).toHaveLength(chips.length)
    expect(result.hiddenCount).toBe(0)
  })

  it('選択中のチップが畳まれる位置なら全部出す(選択が見えなくならない)', () => {
    const chips = maintenanceChips(items(10))
    const hiddenKey = chips.at(-2)!.key // 最後の追加項目(畳まれる側)
    const result = visibleMaintenanceChips(chips, { selectedKey: hiddenKey })
    expect(result.hiddenCount).toBe(0)
    expect(result.visible.some((c) => c.key === hiddenKey)).toBe(true)
  })

  it('選択中のチップが表示側にあるなら畳んだままにする', () => {
    const chips = maintenanceChips(items(10))
    const result = visibleMaintenanceChips(chips, { selectedKey: 'builtin:oil_change' })
    expect(result.hiddenCount).toBe(4)
  })
})

describe('isChipAvailable(車両切り替え時の選択解除)', () => {
  it('その車両に無い項目が選択されていたら false', () => {
    const chips = maintenanceChips([item('item-1', 'ベルト交換')])
    expect(isChipAvailable(chips, 'custom:item-1')).toBe(true)
    expect(isChipAvailable(chips, 'custom:item-99')).toBe(false)
  })

  it('既定種別は常に残る', () => {
    expect(isChipAvailable(maintenanceChips([]), 'builtin:shaken')).toBe(true)
    expect(isChipAvailable(maintenanceChips([]), OTHER_CHIP_KEY)).toBe(true)
  })

  it('未選択(null)は false', () => {
    expect(isChipAvailable(maintenanceChips([]), null)).toBe(false)
  })
})
