/**
 * メンテ記録の同時実施(グループ記録・F-23)の純粋関数テスト
 * 参照: docs/要件定義書.md F-23 / §5.3 /
 *       docs/design/画面設計書.md S-05「種別の複数選択」・S-06・申し送り#3・#7b・#16
 */
import { describe, expect, it } from 'vitest'
import type { MaintenanceRecord, MaintenanceType } from '../types/models'
import {
  assignWorkCosts,
  buildWork,
  duplicatedTargetKeys,
  groupMaintenanceRecords,
  maintenanceDisplayRank,
  matchesMaintenanceTypes,
  readWorkCost,
  sortWorkMembers,
  workItemLabels,
  workMatchesMaintenanceTypes,
  workTargetKeys,
} from './maintenanceGroup'

/** テスト用のメンテ記録(既定値は「v1 の 2026-12-06・43,200km」) */
function record(
  id: string,
  type: MaintenanceType,
  overrides: Partial<MaintenanceRecord> = {},
): MaintenanceRecord {
  return {
    id,
    createdAt: `2026-12-06T00:00:0${id.length}.000Z`,
    updatedAt: '2026-12-06T00:00:00.000Z',
    vehicleId: 'v1',
    type,
    date: '2026-12-06',
    odo: 43200,
    cost: null,
    ...overrides,
  }
}

const items = [
  { id: 'item-belt', name: 'ドライブベルト' },
  { id: 'item-clutch', name: 'クラッチ' },
]

// ---------------------------------------------------------------------------
// 表示順(費用を持つ「先頭」を一意に決める順序)
// ---------------------------------------------------------------------------

describe('表示順(チップの表示順)', () => {
  it('既定種別 → 追加項目(追加順)→ 分類なしの「その他」の順になる', () => {
    const members = [
      record('other', 'other', { typeLabel: 'エアコンフィルタ' }),
      record('clutch', 'other', { customItemId: 'item-clutch' }),
      record('tire', 'tire_change'),
      record('belt', 'other', { customItemId: 'item-belt' }),
      record('oil', 'oil_change'),
    ]
    expect(sortWorkMembers(members, items).map((r) => r.id)).toEqual([
      'oil',
      'tire',
      'belt',
      'clutch',
      'other',
    ])
  })

  it('マスタに無い追加項目(アーカイブ済み)は追加項目の末尾・「その他」より前に入る', () => {
    const members = [
      record('other', 'other'),
      record('gone', 'other', { customItemId: 'item-archived' }),
      record('belt', 'other', { customItemId: 'item-belt' }),
    ]
    expect(sortWorkMembers(members, items).map((r) => r.id)).toEqual(['belt', 'gone', 'other'])
  })

  it('並べ替えは元の配列を壊さない', () => {
    const members = [record('tire', 'tire_change'), record('oil', 'oil_change')]
    sortWorkMembers(members, items)
    expect(members.map((r) => r.id)).toEqual(['tire', 'oil'])
  })

  it('maintenanceDisplayRank: 既定種別 < 追加項目 < その他', () => {
    const oil = maintenanceDisplayRank({ type: 'oil_change' }, items)
    const belt = maintenanceDisplayRank({ type: 'other', customItemId: 'item-belt' }, items)
    const other = maintenanceDisplayRank({ type: 'other' }, items)
    expect(oil).toBeLessThan(belt)
    expect(belt).toBeLessThan(other)
  })
})

// ---------------------------------------------------------------------------
// 項目キー・重複
// ---------------------------------------------------------------------------

describe('項目キー', () => {
  it('workTargetKeys は表示順のチップキーを返す(S-06 詳細の選択済み復元)', () => {
    const members = [
      record('belt', 'other', { customItemId: 'item-belt' }),
      record('oil', 'oil_change'),
    ]
    expect(workTargetKeys(members, items)).toEqual(['builtin:oil_change', 'custom:item-belt'])
  })

  it('duplicatedTargetKeys は重複したキーだけを返す', () => {
    expect(duplicatedTargetKeys(['builtin:oil_change', 'custom:a'])).toEqual([])
    expect(duplicatedTargetKeys(['custom:a', 'builtin:oil_change', 'custom:a'])).toEqual(['custom:a'])
    // 同じキーが3つでも1件だけ報告する
    expect(duplicatedTargetKeys(['x', 'x', 'x'])).toEqual(['x'])
  })
})

// ---------------------------------------------------------------------------
// 費用(作業全体で1つ)
// ---------------------------------------------------------------------------

describe('readWorkCost(費用の読み出し)', () => {
  it('グループ内で唯一 null でない cost を合計として読む', () => {
    const members = [
      record('oil', 'oil_change', { cost: 12800, groupId: 'g1' }),
      record('filter', 'oil_filter', { cost: null, groupId: 'g1' }),
    ]
    expect(readWorkCost(members, items)).toBe(12800)
  })

  it('費用0円(先頭 0・残り null)と未入力(全部 null)を区別できる', () => {
    const zero = [
      record('oil', 'oil_change', { cost: 0, groupId: 'g1' }),
      record('filter', 'oil_filter', { cost: null, groupId: 'g1' }),
    ]
    const empty = [
      record('oil', 'oil_change', { cost: null, groupId: 'g1' }),
      record('filter', 'oil_filter', { cost: null, groupId: 'g1' }),
    ]
    expect(readWorkCost(zero, items)).toBe(0)
    expect(readWorkCost(empty, items)).toBeNull()
  })

  it('費用が先頭以外に入っていても(壊れたデータ)値を失わない', () => {
    const members = [
      record('oil', 'oil_change', { cost: null, groupId: 'g1' }),
      record('filter', 'oil_filter', { cost: 5000, groupId: 'g1' }),
    ]
    expect(readWorkCost(members, items)).toBe(5000)
  })

  it('複数に入っていたら表示順の先頭を採る', () => {
    const members = [
      record('filter', 'oil_filter', { cost: 3000, groupId: 'g1' }),
      record('oil', 'oil_change', { cost: 12800, groupId: 'g1' }),
    ]
    expect(readWorkCost(members, items)).toBe(12800)
  })

  it('単独記録はその記録の cost がそのまま作業の費用になる', () => {
    expect(readWorkCost([record('oil', 'oil_change', { cost: 4800 })], items)).toBe(4800)
  })
})

describe('assignWorkCosts(費用の付け替え・申し送り#7b)', () => {
  it('表示順の先頭だけに金額を入れ、残りは null にする', () => {
    const members = [
      record('belt', 'other', { customItemId: 'item-belt' }),
      record('oil', 'oil_change'),
      record('filter', 'oil_filter'),
    ]
    const costs = assignWorkCosts(members, 12800, items)
    expect(costs.get('oil')).toBe(12800) // 表示順の先頭
    expect(costs.get('filter')).toBeNull()
    expect(costs.get('belt')).toBeNull()
  })

  it('先頭の項目を外しても、新しい先頭に費用が移る(金額が消えない)', () => {
    const before = [
      record('oil', 'oil_change', { cost: 12800, groupId: 'g1' }),
      record('filter', 'oil_filter', { cost: null, groupId: 'g1' }),
      record('belt', 'other', { customItemId: 'item-belt', cost: null, groupId: 'g1' }),
    ]
    const cost = readWorkCost(before, items)
    // オイル交換(費用を持つ先頭)を外した
    const after = before.filter((r) => r.id !== 'oil')
    const costs = assignWorkCosts(after, cost, items)
    expect(costs.get('filter')).toBe(12800) // 新しい先頭に移っている
    expect(costs.get('belt')).toBeNull()
  })

  it('費用0円も先頭に残る(未入力に化けない)', () => {
    const members = [record('oil', 'oil_change'), record('filter', 'oil_filter')]
    const costs = assignWorkCosts(members, 0, items)
    expect(costs.get('oil')).toBe(0)
    expect(costs.get('filter')).toBeNull()
  })

  it('未入力(null)なら全レコードが null になる', () => {
    const members = [record('oil', 'oil_change', { cost: 12800 }), record('filter', 'oil_filter')]
    const costs = assignWorkCosts(members, null, items)
    expect([...costs.values()]).toEqual([null, null])
  })

  it('1項目だけになったらその1件が費用を持つ', () => {
    const costs = assignWorkCosts([record('filter', 'oil_filter')], 12800, items)
    expect(costs.get('filter')).toBe(12800)
  })

  it('費用を素朴に合計しても二重計上にならない(申し送り#4)', () => {
    const members = [record('oil', 'oil_change'), record('filter', 'oil_filter'), record('belt', 'tire_change')]
    const costs = assignWorkCosts(members, 12800, items)
    const total = [...costs.values()].reduce<number>((sum, cost) => sum + (cost ?? 0), 0)
    expect(total).toBe(12800)
  })
})

// ---------------------------------------------------------------------------
// 畳み込み
// ---------------------------------------------------------------------------

describe('groupMaintenanceRecords(1グループ=1行に畳む)', () => {
  /** 日付降順で並んだ一覧(S-06 の listByVehicle の結果を想定) */
  const listed: MaintenanceRecord[] = [
    record('g-oil', 'oil_change', { groupId: 'g1', cost: 12800 }),
    record('g-filter', 'oil_filter', { groupId: 'g1', cost: null }),
    record('g-belt', 'other', { groupId: 'g1', customItemId: 'item-belt', cost: null }),
    record('single', 'wiper', { date: '2026-10-01', odo: 41000, cost: 1800 }),
  ]

  it('同じ groupId は1件の作業になり、単独記録はそのまま1件になる', () => {
    const works = groupMaintenanceRecords(listed, items)
    expect(works).toHaveLength(2)
    expect(works[0].itemCount).toBe(3)
    expect(works[0].isGroup).toBe(true)
    expect(works[1].itemCount).toBe(1)
    expect(works[1].isGroup).toBe(false)
    expect(works[1].groupId).toBeNull()
  })

  it('グループは最初に現れた位置に出る(日付降順の並びを保つ)', () => {
    const works = groupMaintenanceRecords(listed, items)
    expect(works.map((w) => w.date)).toEqual(['2026-12-06', '2026-10-01'])
  })

  it('メンバーは表示順に並び、共有値と費用は作業単位で読める', () => {
    const [work] = groupMaintenanceRecords(listed, items)
    expect(work.records.map((r) => r.id)).toEqual(['g-oil', 'g-filter', 'g-belt'])
    expect(work.head.id).toBe('g-oil')
    expect(work.cost).toBe(12800)
    expect(work.date).toBe('2026-12-06')
    expect(work.odo).toBe(43200)
    expect(work.vehicleId).toBe('v1')
  })

  it('同じ作業の費用は合計1つだけ(行ごとの合計でも二重計上しない)', () => {
    const works = groupMaintenanceRecords(listed, items)
    const byWork = works.reduce((sum, w) => sum + (w.cost ?? 0), 0)
    const byRecord = listed.reduce((sum, r) => sum + (r.cost ?? 0), 0)
    expect(byWork).toBe(14600)
    expect(byRecord).toBe(byWork)
  })

  it('groupId を持つレコードが1件しか無い状態は単独記録として扱う(申し送り#6)', () => {
    const [work] = groupMaintenanceRecords([record('lonely', 'oil_change', { groupId: 'g9' })], items)
    expect(work.isGroup).toBe(false)
    expect(work.itemCount).toBe(1)
    // 自動修復はしない(groupId はそのまま残る)
    expect(work.groupId).toBe('g9')
  })

  it('車両が違えば同じ groupId でも混ざらない', () => {
    const works = groupMaintenanceRecords(
      [
        record('a', 'oil_change', { groupId: 'g1' }),
        record('b', 'oil_change', { groupId: 'g1', vehicleId: 'v2' }),
      ],
      items,
    )
    expect(works).toHaveLength(2)
  })

  it('並びが離れていても同じ groupId はまとまる(最初の位置に出る)', () => {
    const works = groupMaintenanceRecords(
      [
        record('g-oil', 'oil_change', { groupId: 'g1' }),
        record('single', 'wiper', { date: '2026-11-01' }),
        record('g-filter', 'oil_filter', { groupId: 'g1' }),
      ],
      items,
    )
    expect(works).toHaveLength(2)
    expect(works[0].itemCount).toBe(2)
    expect(works[1].records[0].id).toBe('single')
  })

  it('記録が0件なら作業も0件', () => {
    expect(groupMaintenanceRecords([], items)).toEqual([])
  })

  it('buildWork は0件で throw する', () => {
    expect(() => buildWork([], items)).toThrow()
  })
})

// ---------------------------------------------------------------------------
// 種別フィルタ(畳んでから絞る)
// ---------------------------------------------------------------------------

describe('種別フィルタ(S-06・申し送り#16)', () => {
  const work = buildWork(
    [
      record('g-oil', 'oil_change', { groupId: 'g1', cost: 12800 }),
      record('g-tire', 'tire_change', { groupId: 'g1' }),
    ],
    items,
  )

  it('その区分の項目を1つでも含めば行が出る', () => {
    expect(workMatchesMaintenanceTypes(work, ['oil_change', 'oil_filter'])).toBe(true)
    expect(workMatchesMaintenanceTypes(work, ['tire_change', 'tire_rotation'])).toBe(true)
    expect(workMatchesMaintenanceTypes(work, ['shaken', 'legal_inspection'])).toBe(false)
  })

  it('types=null(すべて)は常にヒットする', () => {
    expect(workMatchesMaintenanceTypes(work, null)).toBe(true)
  })

  it('絞り込んでも行の中身(項目・費用)は変わらない', () => {
    // 「オイル」で絞ってもレコードは2件・費用は作業全体の合計のまま
    expect(workMatchesMaintenanceTypes(work, ['oil_change'])).toBe(true)
    expect(work.records).toHaveLength(2)
    expect(work.cost).toBe(12800)
  })

  it('ヒット箇所の判定はレコード単位でできる(該当項目名だけ濃く描く)', () => {
    const hit = work.records.map((r) => matchesMaintenanceTypes(r, ['oil_change']))
    expect(hit).toEqual([true, false])
  })
})

// ---------------------------------------------------------------------------
// 表示用ラベル
// ---------------------------------------------------------------------------

describe('workItemLabels', () => {
  it('表示順の項目名を返す(追加項目はマスタの名前)', () => {
    const work = buildWork(
      [
        record('belt', 'other', { groupId: 'g1', customItemId: 'item-belt' }),
        record('oil', 'oil_change', { groupId: 'g1' }),
      ],
      items,
    )
    expect(workItemLabels(work, items)).toEqual(['オイル交換', 'ドライブベルト'])
  })

  it('マスタに無い追加項目は記録の typeLabel(写し)で表示する', () => {
    const work = buildWork(
      [record('gone', 'other', { customItemId: 'item-archived', typeLabel: 'クーラント' })],
      items,
    )
    expect(workItemLabels(work, items)).toEqual(['クーラント'])
  })

  it('分類なしの「その他」は自由記述名、無ければ「その他」', () => {
    const named = buildWork([record('o1', 'other', { typeLabel: 'エアコンフィルタ' })], items)
    const bare = buildWork([record('o2', 'other')], items)
    expect(workItemLabels(named, items)).toEqual(['エアコンフィルタ'])
    expect(workItemLabels(bare, items)).toEqual(['その他'])
  })
})
