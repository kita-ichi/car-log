/**
 * S-05 種別チップの構成のテスト(F-12 / F-23)
 * 参照: docs/design/画面設計書.md S-05「種別チップの構成」「種別チップ一覧の折りたたみ」
 */
import { describe, expect, it } from 'vitest'
import {
  OTHER_CHIP_KEY,
  TYPEGRID_CLAMP_HEIGHT,
  clampedOutChipKeys,
  isChipAvailable,
  maintenanceChips,
  maintenanceChipsForWork,
  retainAvailableChipKeys,
  selectedChipTargets,
  splitMaintenanceChips,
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

describe('maintenanceChips(車両タイプごとの出し分け)', () => {
  it('バイクではタイヤ交換・ワイパー交換のチップを出さない(ローテーションは出す)', () => {
    const chips = maintenanceChips([], { vehicleType: 'motorcycle' })
    expect(chips.map((c) => c.label)).toEqual([
      'オイル交換',
      'オイルフィルタ',
      'タイヤローテーション',
      '車検',
      '法定点検',
      'バッテリー交換',
      'その他',
    ])
  })

  it('車は従来どおり既定8種+その他(省略時も同じ)', () => {
    expect(maintenanceChips([], { vehicleType: 'car' })).toEqual(maintenanceChips())
    expect(maintenanceChips([], { vehicleType: 'car' })).toHaveLength(9)
  })

  it('ユーザー追加項目と「その他」は車両タイプで減らさない', () => {
    const chips = maintenanceChips([item('a', 'ドライブベルト')], { vehicleType: 'motorcycle' })
    expect(chips.map((c) => c.label).slice(-2)).toEqual(['ドライブベルト', 'その他'])
  })

  it('keepTypes に渡した種別は当てはまらなくても出す(逃げ道・位置は既定の順)', () => {
    const chips = maintenanceChips([], { vehicleType: 'motorcycle', keepTypes: ['wiper'] })
    expect(chips.map((c) => c.label)).toEqual([
      'オイル交換',
      'オイルフィルタ',
      'タイヤローテーション',
      '車検',
      '法定点検',
      'バッテリー交換',
      'ワイパー交換', // 復活(§5.3 の type 順のまま・末尾に寄せない)
      'その他',
    ])
    // タイヤ交換は渡していないので出ない
    expect(chips.map((c) => c.type)).not.toContain('tire_change')
  })

  it('keepTypes は車でも何も変えない(除外が無いので増えない)', () => {
    expect(maintenanceChips([], { vehicleType: 'car', keepTypes: ['wiper'] })).toEqual(
      maintenanceChips(),
    )
  })
})

describe('splitMaintenanceChips(「その他」を固定フッタ行に出す)', () => {
  it('グリッド本体から「その他」を外す', () => {
    const { grid, other } = splitMaintenanceChips(maintenanceChips([item('a', 'ベルト交換')]))
    expect(grid).toHaveLength(9) // 既定8 + 追加1
    expect(grid.some((c) => c.key === OTHER_CHIP_KEY)).toBe(false)
    expect(other?.key).toBe(OTHER_CHIP_KEY)
  })

  it('「その他」が無い一覧でも落ちない', () => {
    const { grid, other } = splitMaintenanceChips([])
    expect(grid).toEqual([])
    expect(other).toBeNull()
  })
})

describe('maintenanceChipsForWork(削除済み項目のチップを編集画面で復活させる)', () => {
  const archived = item('gone', 'ドライブベルト')

  it('アーカイブ済み項目の記録があれば追加項目の末尾に復活する', () => {
    const chips = maintenanceChipsForWork(
      [item('live', 'ブレーキパッド')],
      [
        { type: 'oil_change' },
        { type: 'other', customItemId: 'gone', typeLabel: 'ドライブベルト' },
      ],
      { allItems: [item('live', 'ブレーキパッド'), archived] },
    )
    expect(chips.map((c) => c.label)).toEqual([
      'オイル交換',
      'オイルフィルタ',
      'タイヤ交換',
      'タイヤローテーション',
      '車検',
      '法定点検',
      'バッテリー交換',
      'ワイパー交換',
      'ブレーキパッド',
      'ドライブベルト', // 復活(追加項目の末尾・「その他」の前)
      'その他',
    ])
    expect(chips.find((c) => c.label === 'ドライブベルト')?.key).toBe('custom:gone')
  })

  it('マスタに無ければ記録の typeLabel をラベルにする', () => {
    const chips = maintenanceChipsForWork(
      [],
      [{ type: 'other', customItemId: 'gone', typeLabel: 'プーリー' }],
    )
    expect(chips.at(-2)?.label).toBe('プーリー')
    expect(chips.at(-2)?.customItemId).toBe('gone')
  })

  it('typeLabel も無ければ「その他」をラベルにする(チップは必ず1枠できる)', () => {
    const chips = maintenanceChipsForWork([], [{ type: 'other', customItemId: 'gone' }])
    expect(chips.at(-2)).toMatchObject({ key: 'custom:gone', label: 'その他' })
  })

  it('分類なしの「その他」の記録では復活させない(1枠に2レコードを入れない・申し送り#17)', () => {
    const chips = maintenanceChipsForWork([], [{ type: 'other', typeLabel: 'エアコンフィルタ' }])
    expect(chips).toHaveLength(9) // 既定8 + その他。復活チップは作らない
    expect(chips.filter((c) => c.key === OTHER_CHIP_KEY)).toHaveLength(1)
  })

  it('チップに出ている項目は二重に出さない', () => {
    const chips = maintenanceChipsForWork(
      [item('live', 'ブレーキパッド')],
      [{ type: 'other', customItemId: 'live' }],
    )
    expect(chips.filter((c) => c.customItemId === 'live')).toHaveLength(1)
  })

  it('同じ削除済み項目が2レコードあっても1枠だけ復活する', () => {
    const chips = maintenanceChipsForWork(
      [],
      [
        { type: 'other', customItemId: 'gone', typeLabel: 'プーリー' },
        { type: 'other', customItemId: 'gone', typeLabel: 'プーリー' },
      ],
    )
    expect(chips.filter((c) => c.customItemId === 'gone')).toHaveLength(1)
  })

  it('記録が無ければ通常のチップと同じ', () => {
    expect(maintenanceChipsForWork([item('a', 'ベルト交換')], [])).toEqual(
      maintenanceChips([item('a', 'ベルト交換')]),
    )
  })

  it('バイクでも、その作業に記録がある既定種別のチップは出す(逃げ道)', () => {
    const chips = maintenanceChipsForWork([], [{ type: 'wiper' }], {
      vehicleType: 'motorcycle',
    })
    expect(chips.map((c) => c.type)).toContain('wiper')
    // 記録が無いタイヤ交換は出ない(編集中の作業に関係しないため)
    expect(chips.map((c) => c.type)).not.toContain('tire_change')
  })

  it('バイクで記録が無ければワイパー交換のチップは出ない(新しく選べない)', () => {
    const chips = maintenanceChipsForWork([], [{ type: 'oil_change' }], {
      vehicleType: 'motorcycle',
    })
    expect(chips.map((c) => c.type)).not.toContain('wiper')
  })
})

describe('clampedOutChipKeys(折りたたみは実測した高さで判定する)', () => {
  /** 1行44px・行間8px の3行(= クランプ高 148px)に並んだチップ */
  const row = (key: string, line: number) => ({ key, top: line * 52, height: 44 })

  it('クランプ高(148px)に収まる3行は隠れない', () => {
    const boxes = [row('a', 0), row('b', 1), row('c', 2)]
    expect(clampedOutChipKeys(boxes)).toEqual([])
    expect(TYPEGRID_CLAMP_HEIGHT).toBe(148)
  })

  it('4行目以降は隠れる(下端がクランプ高を超えるもの)', () => {
    const boxes = [row('a', 0), row('b', 2), row('c', 3), row('d', 4)]
    expect(clampedOutChipKeys(boxes)).toEqual(['c', 'd'])
  })

  it('3行目の下端ちょうど(148px)は隠れない(境界)', () => {
    expect(clampedOutChipKeys([{ key: 'edge', top: 104, height: 44 }])).toEqual([])
  })

  it('1pxでも超えたら隠れる(半端に切れたチップを作らない)', () => {
    expect(clampedOutChipKeys([{ key: 'over', top: 105, height: 44 }])).toEqual(['over'])
  })

  it('サブピクセルのゆらぎ(+0.4px)では隠れたと判定しない', () => {
    expect(clampedOutChipKeys([{ key: 'edge', top: 104.4, height: 44 }])).toEqual([])
  })

  it('件数では判定しない(20個が1行に収まるなら何も隠れない)', () => {
    const boxes = Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, top: 0, height: 44 }))
    expect(clampedOutChipKeys(boxes)).toEqual([])
  })

  it('クランプ高を指定できる(2行=96pxなら3行目から隠れる)', () => {
    const boxes = [row('a', 0), row('b', 1), row('c', 2)]
    expect(clampedOutChipKeys(boxes, 96)).toEqual(['c'])
  })

  it('実測前(0件)は何も隠れていない扱い', () => {
    expect(clampedOutChipKeys([])).toEqual([])
  })
})

describe('isChipAvailable / retainAvailableChipKeys(車両切り替え時の選択)', () => {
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

  it('新しい車両に無いチップの選択だけを解除する(申し送り#10)', () => {
    const chips = maintenanceChips([item('item-1', 'ベルト交換')])
    expect(
      retainAvailableChipKeys(chips, ['builtin:oil_change', 'custom:item-99', 'custom:item-1']),
    ).toEqual(['builtin:oil_change', 'custom:item-1'])
  })

  it('全部が無い車両に変えたら0件になる(保存ボタンは無効に戻る)', () => {
    expect(retainAvailableChipKeys(maintenanceChips([]), ['custom:x', 'custom:y'])).toEqual([])
  })

  it('車 → バイクに切り替えたらタイヤ交換の選択だけ解除される', () => {
    const bikeChips = maintenanceChips([], { vehicleType: 'motorcycle' })
    expect(
      retainAvailableChipKeys(bikeChips, [
        'builtin:oil_change',
        'builtin:tire_change',
        'builtin:wiper',
        'builtin:tire_rotation',
      ]),
    ).toEqual(['builtin:oil_change', 'builtin:tire_rotation'])
  })
})

describe('selectedChipTargets(保存用の項目配列)', () => {
  const chips = maintenanceChips([item('item-1', 'ベルト交換')])

  it('チップの表示順で並べる(選択した順にはしない)', () => {
    const targets = selectedChipTargets(
      chips,
      new Set(['custom:item-1', 'builtin:oil_change', 'builtin:shaken']),
    )
    expect(targets).toEqual([
      { type: 'oil_change' },
      { type: 'shaken' },
      { type: 'other', customItemId: 'item-1' },
    ])
  })

  it('追加項目は customItemId を付ける(リマインダーのリセット条件)', () => {
    expect(selectedChipTargets(chips, new Set(['custom:item-1']))).toEqual([
      { type: 'other', customItemId: 'item-1' },
    ])
  })

  it('分類なしの「その他」は名称欄の値を typeLabel に入れる', () => {
    expect(
      selectedChipTargets(chips, new Set([OTHER_CHIP_KEY]), {
        otherName: '  エアコンフィルタ交換  ',
      }),
    ).toEqual([{ type: 'other', typeLabel: 'エアコンフィルタ交換' }])
  })

  it('名称が空なら null(= クリア)を渡す', () => {
    expect(selectedChipTargets(chips, new Set([OTHER_CHIP_KEY]), { otherName: '   ' })).toEqual([
      { type: 'other', typeLabel: null },
    ])
    expect(selectedChipTargets(chips, new Set([OTHER_CHIP_KEY]))).toEqual([
      { type: 'other', typeLabel: null },
    ])
  })

  it('既定種別には typeLabel を渡さない', () => {
    expect(selectedChipTargets(chips, new Set(['builtin:battery']))).toEqual([{ type: 'battery' }])
  })

  it('未選択なら空配列(保存はバリデーションで止まる)', () => {
    expect(selectedChipTargets(chips, new Set())).toEqual([])
  })
})
