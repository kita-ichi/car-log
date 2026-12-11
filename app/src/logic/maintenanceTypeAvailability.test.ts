/**
 * 既定メンテ種別の車両タイプごとの出し分けのテスト
 * 参照: docs/要件定義書.md §6.2 既定値表(車両タイプの注記)/
 *       docs/design/画面設計書.md S-05「種別チップの構成」・S-10a
 */
import { describe, expect, it } from 'vitest'
import type { MaintenanceType, ReminderRule } from '../types/models'
import { MAINTENANCE_TYPE_ORDER } from './labels'
import {
  HIDDEN_MAINTENANCE_TYPES,
  isMaintenanceTypeAvailable,
  isMaintenanceTypeVisible,
  maintenanceTypesFor,
  visibleReminderRules,
} from './maintenanceTypeAvailability'

/** 判定に必要なフィールドだけのルール(ReminderRule のサブセットで足りる) */
const rule = (maintenanceType: MaintenanceType, customItemId?: string) => ({
  maintenanceType,
  ...(customItemId ? { customItemId } : {}),
})

describe('isMaintenanceTypeAvailable(車両タイプに当てはまる種別か)', () => {
  it('車は従来どおり全種別を出す', () => {
    for (const type of MAINTENANCE_TYPE_ORDER) {
      expect(isMaintenanceTypeAvailable(type, 'car')).toBe(true)
    }
    expect(HIDDEN_MAINTENANCE_TYPES.car).toEqual([])
  })

  it('バイクではワイパー交換を出さない(装備が無い)', () => {
    expect(isMaintenanceTypeAvailable('wiper', 'motorcycle')).toBe(false)
  })

  it('バイクではタイヤ交換を出さない(フロント/リアの2項目と重複する)', () => {
    expect(isMaintenanceTypeAvailable('tire_change', 'motorcycle')).toBe(false)
  })

  it('バイクでもタイヤローテーションは出す(前後を入れ替える人がいる)', () => {
    expect(isMaintenanceTypeAvailable('tire_rotation', 'motorcycle')).toBe(true)
  })

  it('「その他」はどの車両タイプでも出す(ユーザー追加項目と自由記述の枠)', () => {
    expect(isMaintenanceTypeAvailable('other', 'motorcycle')).toBe(true)
    expect(isMaintenanceTypeAvailable('other', 'car')).toBe(true)
  })

  it('オイル交換・車検などバイクにもある種別はそのまま出す', () => {
    for (const type of ['oil_change', 'oil_filter', 'shaken', 'legal_inspection', 'battery'] as const) {
      expect(isMaintenanceTypeAvailable(type, 'motorcycle')).toBe(true)
    }
  })
})

describe('maintenanceTypesFor(車両タイプごとの種別一覧)', () => {
  it('車は §5.3 の9種をその順で返す', () => {
    expect(maintenanceTypesFor('car')).toEqual([...MAINTENANCE_TYPE_ORDER])
  })

  it('バイクはタイヤ交換・ワイパー交換を抜いた7種(並び順は変えない)', () => {
    expect(maintenanceTypesFor('motorcycle')).toEqual([
      'oil_change',
      'oil_filter',
      'tire_rotation',
      'shaken',
      'legal_inspection',
      'battery',
      'other',
    ])
  })
})

describe('isMaintenanceTypeVisible(逃げ道: 記録があれば出す)', () => {
  it('当てはまらない種別でも、その記録があれば出す', () => {
    expect(isMaintenanceTypeVisible('wiper', 'motorcycle', ['wiper'])).toBe(true)
    expect(isMaintenanceTypeVisible('tire_change', 'motorcycle', new Set(['tire_change'] as const))).toBe(
      true,
    )
  })

  it('記録が無ければ出さない', () => {
    expect(isMaintenanceTypeVisible('wiper', 'motorcycle')).toBe(false)
    expect(isMaintenanceTypeVisible('wiper', 'motorcycle', ['oil_change'])).toBe(false)
  })

  it('当てはまる種別は記録が無くても出す', () => {
    expect(isMaintenanceTypeVisible('wiper', 'car')).toBe(true)
    expect(isMaintenanceTypeVisible('tire_rotation', 'motorcycle')).toBe(true)
  })
})

describe('visibleReminderRules(S-10 の一覧・判定に出すルール)', () => {
  it('車のルールは1件も減らない', () => {
    const rules = MAINTENANCE_TYPE_ORDER.filter((t) => t !== 'other').map((t) => rule(t))
    expect(visibleReminderRules(rules, 'car')).toEqual(rules)
  })

  it('バイクではタイヤ交換・ワイパー交換のルールを除く', () => {
    const rules = [rule('oil_change'), rule('tire_change'), rule('tire_rotation'), rule('wiper')]
    expect(visibleReminderRules(rules, 'motorcycle').map((r) => r.maintenanceType)).toEqual([
      'oil_change',
      'tire_rotation',
    ])
  })

  it('記録があるルールは除かない(隠したせいで判定が消えないこと)', () => {
    const rules = [rule('wiper'), rule('tire_change')]
    const visible = visibleReminderRules(rules, 'motorcycle', [
      { type: 'wiper' },
      { type: 'oil_change' },
    ])
    expect(visible.map((r) => r.maintenanceType)).toEqual(['wiper'])
  })

  it('ユーザー追加項目のルールは車両タイプで絞らない(車両ごとのマスタ)', () => {
    const rules = [rule('other', 'item-1'), rule('wiper')]
    expect(visibleReminderRules(rules, 'motorcycle')).toEqual([rule('other', 'item-1')])
  })

  it('分類なしの「その他」のルールも除かない(通常は作れないが落とさない)', () => {
    const rules = [rule('other')]
    expect(visibleReminderRules(rules, 'motorcycle')).toEqual(rules)
  })

  it('ReminderRule をそのまま渡しても型が保たれる(元のオブジェクトを返す)', () => {
    const full: ReminderRule = {
      id: 'r1',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      vehicleId: 'v1',
      maintenanceType: 'oil_change',
      intervalKm: 5000,
      isEnabled: true,
    }
    const visible = visibleReminderRules([full], 'motorcycle')
    expect(visible[0]).toBe(full)
  })
})
