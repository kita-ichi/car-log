import { describe, expect, it } from 'vitest'
import {
  INTERVAL_SANE_RANGE,
  MAX_ITEM_NAME_LENGTH,
  validateFuelRecord,
  validateMaintenanceItem,
  validateMaintenanceRecord,
  validateReminderRule,
  validateVehicle,
} from './validation'
import type { FuelRecordForCalc } from './fuelEconomy'

const codes = (result: { issues: { code: string }[] }) => result.issues.map((i) => i.code)

describe('validateFuelRecord(給油入力・画面設計書 §0.2)', () => {
  const validInput = {
    date: '2026-07-03',
    odo: 10500,
    fuelAmount: 25,
    isFullTank: true,
  }

  it('ODO・給油量・日付が揃っていれば保存可(金額は任意 = 未入力でもエラーなし)', () => {
    const result = validateFuelRecord(validInput)
    expect(result.errors).toHaveLength(0)
    expect(result.canSave).toBe(true)
  })

  it('ODO未入力はエラー(保存不可)', () => {
    const result = validateFuelRecord({ ...validInput, odo: null })
    expect(codes(result)).toContain('odo_required')
    expect(result.canSave).toBe(false)
  })

  it('給油量未入力はエラー(保存不可)', () => {
    const result = validateFuelRecord({ ...validInput, fuelAmount: null })
    expect(codes(result)).toContain('fuel_amount_required')
    expect(result.canSave).toBe(false)
  })

  it('金額がマイナスの場合のみ金額エラーになる', () => {
    expect(validateFuelRecord({ ...validInput, totalPrice: null }).canSave).toBe(true)
    expect(validateFuelRecord({ ...validInput, totalPrice: 6000 }).canSave).toBe(true)
    expect(validateFuelRecord({ ...validInput, totalPrice: -100 }).canSave).toBe(false)
  })

  it('ODO逆行は警告(保存はブロックしない)', () => {
    const result = validateFuelRecord(validInput, { previousOdo: 11000 })
    const warning = result.warnings.find((w) => w.code === 'odo_reversal')
    expect(warning).toBeDefined()
    expect(warning?.level).toBe('warning')
    expect(result.canSave).toBe(true) // 要件 §6.1: 警告表示のみで保存可
  })

  it('前回ODO以上なら逆行警告は出ない', () => {
    const result = validateFuelRecord(validInput, { previousOdo: 10500 })
    expect(codes(result)).not.toContain('odo_reversal')
  })

  it('基準(previousOdo)が無ければ逆行警告は出ない — 登録時ODO未設定の車両の最初の給油', () => {
    expect(codes(validateFuelRecord({ ...validInput, odo: 0 }, { previousOdo: null }))).not.toContain(
      'odo_reversal',
    )
    expect(codes(validateFuelRecord({ ...validInput, odo: 0 }, {}))).not.toContain('odo_reversal')
  })

  it('タンク容量超過は警告(保存可)', () => {
    const result = validateFuelRecord(
      { ...validInput, fuelAmount: 45 },
      { tankCapacity: 40 },
    )
    expect(codes(result)).toContain('tank_capacity_exceeded')
    expect(result.canSave).toBe(true)
  })

  it('タンク容量が未設定なら容量警告は出ない', () => {
    const result = validateFuelRecord({ ...validInput, fuelAmount: 45 })
    expect(codes(result)).not.toContain('tank_capacity_exceeded')
  })

  it('算出燃費が1〜60km/L範囲外なら警告(保存可)', () => {
    const existingRecords: FuelRecordForCalc[] = [
      { id: 'a', date: '2026-06-01', odo: 10000, fuelAmount: 40, isFullTank: true },
    ]
    // 0.8 km/L(範囲外・低すぎ)
    const low = validateFuelRecord(
      { ...validInput, odo: 10020, fuelAmount: 25 },
      { existingRecords },
    )
    expect(codes(low)).toContain('economy_out_of_range')
    expect(low.canSave).toBe(true)

    // 100 km/L(範囲外・高すぎ)
    const high = validateFuelRecord(
      { ...validInput, odo: 10500, fuelAmount: 5 },
      { existingRecords },
    )
    expect(codes(high)).toContain('economy_out_of_range')

    // 20 km/L(正常範囲)
    const ok = validateFuelRecord(
      { ...validInput, odo: 10500, fuelAmount: 25 },
      { existingRecords },
    )
    expect(codes(ok)).not.toContain('economy_out_of_range')
  })

  it('過去日付の後追い入力でも実際の時系列位置で燃費範囲を判定する', () => {
    // a(満タン基準)→ [後追い入力] → b(満タン・確定済み)
    const existingRecords: FuelRecordForCalc[] = [
      { id: 'a', date: '2026-06-01', odo: 10000, fuelAmount: 40, isFullTank: true },
      { id: 'b', date: '2026-06-20', odo: 10500, fuelAmount: 25, isFullTank: true },
    ]
    // 06-10 の後追い入力: 区間は a→入力(300km ÷ 4L = 75 km/L)→ 範囲外警告が出るべき
    // (旧実装は入力を時系列最後として扱い、b 基準の逆行扱いで警告を出せなかった)
    const result = validateFuelRecord(
      { date: '2026-06-10', odo: 10300, fuelAmount: 4, isFullTank: true },
      { existingRecords },
    )
    expect(codes(result)).toContain('economy_out_of_range')

    // 正常燃費(300km ÷ 15L = 20 km/L)なら警告なし
    const ok = validateFuelRecord(
      { date: '2026-06-10', odo: 10300, fuelAmount: 15, isFullTank: true },
      { existingRecords },
    )
    expect(codes(ok)).not.toContain('economy_out_of_range')
  })

  it('初回給油(既存記録なし)では燃費範囲警告は出ない(計算不能のため)', () => {
    const result = validateFuelRecord(validInput, { existingRecords: [] })
    expect(codes(result)).not.toContain('economy_out_of_range')
  })

  it('給油日未入力はエラー(保存不可)', () => {
    const result = validateFuelRecord({ ...validInput, date: null })
    expect(codes(result)).toContain('date_required')
    expect(result.canSave).toBe(false)
  })

  it('給油量0・マイナスはエラー(保存不可)', () => {
    expect(codes(validateFuelRecord({ ...validInput, fuelAmount: 0 }))).toContain('invalid_number')
    expect(validateFuelRecord({ ...validInput, fuelAmount: 0 }).canSave).toBe(false)
    expect(validateFuelRecord({ ...validInput, fuelAmount: -5 }).canSave).toBe(false)
  })

  it('ODOマイナスはエラー、ODO=0は許容', () => {
    expect(validateFuelRecord({ ...validInput, odo: -1 }).canSave).toBe(false)
    expect(validateFuelRecord({ ...validInput, odo: 0 }).canSave).toBe(true)
  })

  it('燃費境界値: ちょうど1km/L・60km/Lは警告なし、範囲外(0.5・61)は警告', () => {
    const existingRecords: FuelRecordForCalc[] = [
      { id: 'a', date: '2026-06-01', odo: 10000, fuelAmount: 40, isFullTank: true },
    ]
    const check = (odo: number, fuelAmount: number) =>
      codes(validateFuelRecord({ ...validInput, odo, fuelAmount }, { existingRecords }))

    expect(check(10001, 1)).not.toContain('economy_out_of_range') // ちょうど 1 km/L
    expect(check(10060, 1)).not.toContain('economy_out_of_range') // ちょうど 60 km/L
    expect(check(10001, 2)).toContain('economy_out_of_range') // 0.5 km/L(下限外)
    expect(check(10061, 1)).toContain('economy_out_of_range') // 61 km/L(上限外)
  })

  it('タンク容量境界値: ちょうど容量までは警告なし、超えたら警告', () => {
    expect(
      codes(validateFuelRecord({ ...validInput, fuelAmount: 40 }, { tankCapacity: 40 })),
    ).not.toContain('tank_capacity_exceeded')
    expect(
      codes(validateFuelRecord({ ...validInput, fuelAmount: 40.01 }, { tankCapacity: 40 })),
    ).toContain('tank_capacity_exceeded')
  })

  it('ODO同値(前回ODOと同じ)は逆行警告を出さない', () => {
    const result = validateFuelRecord({ ...validInput, odo: 10500 }, { previousOdo: 10500 })
    expect(codes(result)).not.toContain('odo_reversal')
  })

  it('部分給油(満タンOFF)では燃費範囲警告は出ない(燃費未確定のため)', () => {
    const existingRecords: FuelRecordForCalc[] = [
      { id: 'a', date: '2026-06-01', odo: 10000, fuelAmount: 40, isFullTank: true },
    ]
    const result = validateFuelRecord(
      { ...validInput, odo: 10020, fuelAmount: 25, isFullTank: false },
      { existingRecords },
    )
    expect(codes(result)).not.toContain('economy_out_of_range')
  })

  it('未来日付は警告(保存はブロックしない)— B-3', () => {
    const result = validateFuelRecord(
      { ...validInput, date: '2026-07-05' },
      { today: '2026-07-04' },
    )
    const warning = result.warnings.find((w) => w.code === 'future_date')
    expect(warning).toBeDefined()
    expect(warning?.level).toBe('warning')
    expect(warning?.field).toBe('date')
    expect(result.canSave).toBe(true) // 保存可
  })

  it('今日・過去の日付なら未来日付警告は出ない', () => {
    expect(
      codes(validateFuelRecord({ ...validInput, date: '2026-07-04' }, { today: '2026-07-04' })),
    ).not.toContain('future_date')
    expect(
      codes(validateFuelRecord({ ...validInput, date: '2026-01-01' }, { today: '2026-07-04' })),
    ).not.toContain('future_date')
  })

  it('today 省略時は端末ローカルの今日を基準にする(遠い未来は必ず警告)', () => {
    expect(codes(validateFuelRecord({ ...validInput, date: '2999-01-01' }))).toContain(
      'future_date',
    )
  })

  it('エラーと警告が同時に発生し得る(未入力エラー + 容量超過警告)', () => {
    const result = validateFuelRecord(
      { date: '2026-07-03', odo: null, fuelAmount: 45, isFullTank: true },
      { tankCapacity: 40 },
    )
    expect(result.errors.length).toBeGreaterThan(0)
    expect(codes(result)).toContain('tank_capacity_exceeded')
    expect(result.canSave).toBe(false)
  })
})

describe('validateVehicle(車両フォーム・S-08)', () => {
  const validInput = { name: 'ノート', initialOdo: 10000 }

  it('車両名だけで保存可(登録時ODO含め他は任意)', () => {
    expect(validateVehicle(validInput).canSave).toBe(true)
    expect(validateVehicle({ name: 'ノート' }).canSave).toBe(true)
  })

  it('車両名未入力・空白のみはエラー', () => {
    expect(codes(validateVehicle({ ...validInput, name: null }))).toContain('name_required')
    expect(codes(validateVehicle({ ...validInput, name: '' }))).toContain('name_required')
    expect(codes(validateVehicle({ ...validInput, name: '   ' }))).toContain('name_required')
    expect(validateVehicle({ ...validInput, name: '' }).canSave).toBe(false)
  })

  it('登録時ODOは未入力OK(任意)、入力時のみマイナス・NaNはエラー、0は許容', () => {
    expect(validateVehicle({ ...validInput, initialOdo: null }).canSave).toBe(true)
    expect(validateVehicle({ ...validInput, initialOdo: undefined }).canSave).toBe(true)
    const negative = validateVehicle({ ...validInput, initialOdo: -1 })
    expect(codes(negative)).toContain('invalid_number')
    expect(negative.canSave).toBe(false)
    expect(validateVehicle({ ...validInput, initialOdo: Number.NaN }).canSave).toBe(false)
    expect(validateVehicle({ ...validInput, initialOdo: 0 }).canSave).toBe(true)
  })

  it('タンク容量は未入力OK・0以下はエラー', () => {
    expect(validateVehicle({ ...validInput, tankCapacity: null }).canSave).toBe(true)
    expect(validateVehicle({ ...validInput, tankCapacity: 41 }).canSave).toBe(true)
    const zero = validateVehicle({ ...validInput, tankCapacity: 0 })
    expect(codes(zero)).toContain('invalid_number')
    expect(zero.canSave).toBe(false)
    expect(validateVehicle({ ...validInput, tankCapacity: -5 }).canSave).toBe(false)
  })
})

describe('validateMaintenanceRecord(メンテ入力・S-05)', () => {
  const validInput = { type: 'oil_change', date: '2026-07-03', odo: 10500 }

  it('種別・日付・ODOが揃っていれば保存可(費用は任意)', () => {
    expect(validateMaintenanceRecord(validInput).canSave).toBe(true)
  })

  it('種別未選択はエラー', () => {
    const result = validateMaintenanceRecord({ ...validInput, type: null })
    expect(codes(result)).toContain('maintenance_type_required')
    expect(result.canSave).toBe(false)
  })

  it('ODO未入力はエラー', () => {
    const result = validateMaintenanceRecord({ ...validInput, odo: null })
    expect(codes(result)).toContain('odo_required')
    expect(result.canSave).toBe(false)
  })

  it('費用は0円可・マイナスはエラー', () => {
    expect(validateMaintenanceRecord({ ...validInput, cost: 0 }).canSave).toBe(true)
    expect(validateMaintenanceRecord({ ...validInput, cost: -1 }).canSave).toBe(false)
  })

  it('ODO逆行は警告(保存可)', () => {
    const result = validateMaintenanceRecord(validInput, { previousOdo: 11000 })
    expect(codes(result)).toContain('odo_reversal')
    expect(result.canSave).toBe(true)
  })

  it('未来日付は警告(保存はブロックしない)— B-3', () => {
    const result = validateMaintenanceRecord(
      { ...validInput, date: '2026-08-01' },
      { today: '2026-07-04' },
    )
    expect(codes(result)).toContain('future_date')
    expect(result.canSave).toBe(true)

    expect(
      codes(validateMaintenanceRecord({ ...validInput, date: '2026-07-04' }, { today: '2026-07-04' })),
    ).not.toContain('future_date')
  })
})

describe('validateMaintenanceRecord(種別の複数選択・F-23)', () => {
  const base = { date: '2026-12-06', odo: 43200 }

  it('1件以上選んでいれば保存可(件数の上限は設けない)', () => {
    expect(
      validateMaintenanceRecord({ ...base, targetKeys: ['builtin:oil_change'] }).canSave,
    ).toBe(true)
    expect(
      validateMaintenanceRecord({
        ...base,
        targetKeys: [
          'builtin:oil_change',
          'builtin:oil_filter',
          'custom:item-1',
          'custom:item-2',
          'builtin:other',
        ],
      }).canSave,
    ).toBe(true)
  })

  it('0件はエラー(メッセージは単一選択時代のまま)', () => {
    const result = validateMaintenanceRecord({ ...base, targetKeys: [] })
    expect(codes(result)).toContain('maintenance_type_required')
    expect(result.errors[0].message).toBe('種別を選択してください')
    expect(result.canSave).toBe(false)
  })

  it('同じ項目を二重に含む選択はエラー(1レコード=1項目を保つ)', () => {
    const result = validateMaintenanceRecord({
      ...base,
      targetKeys: ['builtin:oil_change', 'custom:item-1', 'builtin:oil_change'],
    })
    expect(codes(result)).toContain('maintenance_type_duplicated')
    expect(result.canSave).toBe(false)
  })

  it('targetKeys を渡したときは type を見ない(複数選択が正)', () => {
    // type が空でもチップが選ばれていれば保存できる
    expect(
      validateMaintenanceRecord({ ...base, type: null, targetKeys: ['builtin:oil_change'] }).canSave,
    ).toBe(true)
    // 逆に type があってもチップが0件なら保存できない
    expect(
      validateMaintenanceRecord({ ...base, type: 'oil_change', targetKeys: [] }).canSave,
    ).toBe(false)
  })

  it('targetKeys 未指定なら従来どおり type を見る(既存の呼び出しはそのまま)', () => {
    expect(validateMaintenanceRecord({ ...base, type: 'oil_change' }).canSave).toBe(true)
    expect(validateMaintenanceRecord({ ...base, type: null }).canSave).toBe(false)
  })

  it('複数選択でもODO必須・費用0円可・ODO逆行警告は従来どおり', () => {
    const keys = ['builtin:oil_change', 'builtin:oil_filter']
    expect(
      codes(validateMaintenanceRecord({ ...base, odo: null, targetKeys: keys })),
    ).toContain('odo_required')
    expect(validateMaintenanceRecord({ ...base, cost: 0, targetKeys: keys }).canSave).toBe(true)
    const warned = validateMaintenanceRecord({ ...base, targetKeys: keys }, { previousOdo: 44000 })
    expect(codes(warned)).toContain('odo_reversal')
    expect(warned.canSave).toBe(true)
  })
})

describe('validateMaintenanceItem(メンテ項目 S-10a)', () => {
  it('項目名があれば保存できる(前後の空白は無視する)', () => {
    expect(validateMaintenanceItem({ name: 'ベルト交換' }).canSave).toBe(true)
    expect(validateMaintenanceItem({ name: '  ベルト交換  ' }).canSave).toBe(true)
  })

  it('項目名は必須', () => {
    for (const name of [undefined, null, '', '   ']) {
      const result = validateMaintenanceItem({ name })
      expect(result.canSave).toBe(false)
      expect(codes(result)).toContain('name_required')
    }
  })

  it(`項目名は${MAX_ITEM_NAME_LENGTH}文字以内(境界を含む)`, () => {
    expect(validateMaintenanceItem({ name: 'あ'.repeat(MAX_ITEM_NAME_LENGTH) }).canSave).toBe(true)
    const tooLong = validateMaintenanceItem({ name: 'あ'.repeat(MAX_ITEM_NAME_LENGTH + 1) })
    expect(tooLong.canSave).toBe(false)
    expect(codes(tooLong)).toContain('name_too_long')
  })

  it('同一車両内の重複名を弾く(空白の違いは同じ名前として扱う)', () => {
    const context = { existingNames: ['ベルト交換', 'ブレーキパッド'] }
    const dup = validateMaintenanceItem({ name: ' ベルト交換 ' }, context)
    expect(dup.canSave).toBe(false)
    expect(codes(dup)).toContain('name_duplicated')
    expect(validateMaintenanceItem({ name: 'クーラント' }, context).canSave).toBe(true)
  })

  it('編集時は自分の名前を除いて渡せば重複にならない', () => {
    // 自分自身('ベルト交換')を除いた既存名を渡す運用
    expect(validateMaintenanceItem({ name: 'ベルト交換' }, { existingNames: ['クーラント'] }).canSave).toBe(
      true,
    )
  })
})

describe('validateReminderRule(リマインダー S-10a)', () => {
  it('距離・期間のどちらか一方があれば保存できる', () => {
    expect(validateReminderRule({ intervalKm: 5000 }).canSave).toBe(true)
    expect(validateReminderRule({ intervalMonths: 6 }).canSave).toBe(true)
    expect(validateReminderRule({ intervalKm: 5000, intervalMonths: 6 }).canSave).toBe(true)
  })

  it('どちらも未入力はエラー', () => {
    const result = validateReminderRule({ intervalKm: null, intervalMonths: undefined })
    expect(result.canSave).toBe(false)
    expect(codes(result)).toContain('interval_required')
    expect(result.errors[0].field).toBe('intervalKm')
  })

  it('0以下の間隔はエラー', () => {
    expect(codes(validateReminderRule({ intervalKm: 0 }))).toContain('invalid_number')
    expect(codes(validateReminderRule({ intervalKm: -100 }))).toContain('invalid_number')
    expect(codes(validateReminderRule({ intervalMonths: 0 }))).toContain('invalid_number')
  })

  it('期間間隔は月単位の整数(小数はエラー。距離は小数でも可)', () => {
    const fraction = validateReminderRule({ intervalMonths: 1.5 })
    expect(fraction.canSave).toBe(false)
    expect(codes(fraction)).toContain('not_integer')
    expect(fraction.errors[0].field).toBe('intervalMonths')
    expect(validateReminderRule({ intervalKm: 5000.5 }).canSave).toBe(true)
  })

  it('メッセージは日本語の表示文そのまま', () => {
    expect(validateReminderRule({}).errors[0].message).toBe(
      '距離間隔(km)と期間間隔(ヶ月)のどちらか一方は入力してください',
    )
  })

  it('極端な距離間隔は警告だけ(保存はブロックしない)', () => {
    const tooShort = validateReminderRule({ intervalKm: INTERVAL_SANE_RANGE.minKm - 1 })
    expect(tooShort.canSave).toBe(true)
    expect(codes(tooShort)).toContain('interval_out_of_range')
    expect(tooShort.warnings[0].field).toBe('intervalKm')

    const tooLong = validateReminderRule({ intervalKm: INTERVAL_SANE_RANGE.maxKm + 1 })
    expect(tooLong.canSave).toBe(true)
    expect(codes(tooLong)).toContain('interval_out_of_range')
  })

  it('極端な期間間隔(10年超)は警告だけ', () => {
    const result = validateReminderRule({ intervalMonths: INTERVAL_SANE_RANGE.maxMonths + 1 })
    expect(result.canSave).toBe(true)
    expect(result.warnings[0].field).toBe('intervalMonths')
  })

  it('境界ちょうど(100km・200,000km・120ヶ月)は警告を出さない', () => {
    expect(validateReminderRule({ intervalKm: INTERVAL_SANE_RANGE.minKm }).warnings).toHaveLength(0)
    expect(validateReminderRule({ intervalKm: INTERVAL_SANE_RANGE.maxKm }).warnings).toHaveLength(0)
    expect(
      validateReminderRule({ intervalMonths: INTERVAL_SANE_RANGE.maxMonths }).warnings,
    ).toHaveLength(0)
  })

  it('0以下の間隔はエラーのみ(極端値の警告は重ねない)', () => {
    expect(codes(validateReminderRule({ intervalKm: -5 }))).not.toContain('interval_out_of_range')
  })
})
