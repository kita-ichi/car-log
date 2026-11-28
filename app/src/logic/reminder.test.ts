/**
 * リマインダー判定(F-12)のテスト
 * 参照: docs/要件定義書.md §6.2 / §5.4
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REMINDER_RULES,
  SOON_WITHIN_DAYS,
  SOON_WITHIN_KM,
  addMonths,
  compareReminderUrgency,
  daysBetween,
  estimateCurrentOdo,
  evaluateReminders,
  isSameTarget,
  judgeReminder,
  maintenanceTargetKey,
  recordTarget,
  ruleTarget,
  summarizeReminders,
  type MaintenanceRecordForCalc,
  type ReminderContext,
  type ReminderRuleForCalc,
} from './reminder'

// ---------------------------------------------------------------------------
// テストデータのビルダー
// ---------------------------------------------------------------------------

const rule = (over: Partial<ReminderRuleForCalc> = {}): ReminderRuleForCalc => ({
  id: 'rule-1',
  vehicleId: 'v1',
  maintenanceType: 'oil_change',
  isEnabled: true,
  ...over,
})

const record = (over: Partial<MaintenanceRecordForCalc> = {}): MaintenanceRecordForCalc => ({
  id: 'rec-1',
  vehicleId: 'v1',
  type: 'oil_change',
  date: '2026-01-01',
  odo: 10000,
  ...over,
})

const ctx = (over: Partial<ReminderContext> = {}): ReminderContext => ({
  vehicleId: 'v1',
  currentOdo: 10000,
  today: '2026-01-01',
  ...over,
})

// ---------------------------------------------------------------------------
// 月の加算(§6.2 期間間隔)
// ---------------------------------------------------------------------------

describe('addMonths', () => {
  it('同じ日が存在する月はその日になる', () => {
    expect(addMonths('2026-01-15', 6)).toBe('2026-07-15')
    expect(addMonths('2026-07-15', 24)).toBe('2028-07-15')
    expect(addMonths('2026-01-15', 0)).toBe('2026-01-15')
  })

  it('月末日の加算は加算先の月末に丸める(1/31 + 1ヶ月 = 2/28)', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-03-31', 1)).toBe('2026-04-30')
    expect(addMonths('2026-05-31', 1)).toBe('2026-06-30')
    // 翌月1日に繰り越さない(Date の既定挙動を使っていないこと)
    expect(addMonths('2026-01-31', 1)).not.toBe('2026-03-03')
  })

  it('うるう年の 1/31 + 1ヶ月 は 2/29 になる', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
  })

  it('2/29 の1年後(12ヶ月)は平年の 2/28 になる', () => {
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28')
    expect(addMonths('2024-02-29', 48)).toBe('2028-02-29') // 次のうるう年なら 2/29
  })

  it('年をまたぐ加算ができる', () => {
    expect(addMonths('2025-12-31', 2)).toBe('2026-02-28')
    expect(addMonths('2025-11-30', 36)).toBe('2028-11-30')
    expect(addMonths('2024-02-29', 1)).toBe('2024-03-29')
  })

  it('マイナスの月数でも遡れる(月末は丸める)', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15')
  })

  it('実在しない日付・形式違いは null', () => {
    expect(addMonths('2026-02-30', 1)).toBeNull()
    expect(addMonths('2026-13-01', 1)).toBeNull()
    expect(addMonths('2026/01/01', 1)).toBeNull()
    expect(addMonths('', 1)).toBeNull()
    expect(addMonths('2026-01-01', 1.5)).toBeNull()
  })
})

describe('daysBetween', () => {
  it('同じ日は0、未来は正、過去は負', () => {
    expect(daysBetween('2026-01-01', '2026-01-01')).toBe(0)
    expect(daysBetween('2026-01-01', '2026-01-15')).toBe(14)
    expect(daysBetween('2026-01-15', '2026-01-01')).toBe(-14)
  })

  it('うるう日・月末をまたいでも暦日で数える', () => {
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2) // 2/29 を含む
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1) // 平年
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365)
    expect(daysBetween('2024-01-01', '2025-01-01')).toBe(366) // うるう年
  })

  it('不正な日付は null', () => {
    expect(daysBetween('2026-02-30', '2026-03-01')).toBeNull()
    expect(daysBetween('2026-01-01', 'bad')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 現在ODOの推定(§6.2)
// ---------------------------------------------------------------------------

describe('estimateCurrentOdo', () => {
  it('最新の給油記録のODOを使う(initialOdo より優先)', () => {
    expect(estimateCurrentOdo({ latestFuelOdo: 52300, initialOdo: 10000 })).toBe(52300)
  })

  it('給油記録が無ければ車両の initialOdo を使う', () => {
    expect(estimateCurrentOdo({ latestFuelOdo: null, initialOdo: 10000 })).toBe(10000)
    expect(estimateCurrentOdo({ initialOdo: 10000 })).toBe(10000)
  })

  it('どちらも無ければ null(= 距離判定は不可)', () => {
    expect(estimateCurrentOdo({})).toBeNull()
    expect(estimateCurrentOdo({ latestFuelOdo: null, initialOdo: null })).toBeNull()
  })

  it('ODO 0 は「未設定」ではなく値として扱う', () => {
    expect(estimateCurrentOdo({ latestFuelOdo: 0, initialOdo: 10000 })).toBe(0)
    expect(estimateCurrentOdo({ initialOdo: 0 })).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 判定対象のキー(既定種別 / ユーザー追加項目)
// ---------------------------------------------------------------------------

describe('判定対象のキー', () => {
  it('既定種別とユーザー追加項目は別の名前空間になる', () => {
    expect(maintenanceTargetKey({ type: 'oil_change' })).toBe('builtin:oil_change')
    expect(maintenanceTargetKey({ type: 'other', customItemId: 'item-a' })).toBe('custom:item-a')
    expect(maintenanceTargetKey({ type: 'other' })).toBe('builtin:other')
  })

  it('ユーザー追加項目が違えば別の対象(「その他」に混ざらない)', () => {
    const belt = { type: 'other' as const, customItemId: 'item-belt' }
    const pad = { type: 'other' as const, customItemId: 'item-pad' }
    expect(isSameTarget(belt, pad)).toBe(false)
    expect(isSameTarget(belt, { type: 'other' })).toBe(false) // 分類なしの「その他」とも別
    expect(isSameTarget(belt, { ...belt })).toBe(true)
  })

  it('既定種別では customItemId を無視する(付いていてもキーは種別)', () => {
    expect(ruleTarget({ maintenanceType: 'shaken' })).toEqual({ type: 'shaken' })
    expect(maintenanceTargetKey({ type: 'oil_change', customItemId: 'item-a' })).toBe('builtin:oil_change')
  })

  it('ルール・記録のどちらからでも同じ対象を取り出せる', () => {
    const r = rule({ maintenanceType: 'other', customItemId: 'item-belt' })
    const m = record({ type: 'other', customItemId: 'item-belt' })
    expect(isSameTarget(ruleTarget(r), recordTarget(m))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 距離のみのルール
// ---------------------------------------------------------------------------

describe('判定: 距離のみ', () => {
  const kmRule = rule({ intervalKm: 5000 })
  const base = [record({ odo: 10000, date: '2026-01-01' })]
  const judge = (currentOdo: number | null) => judgeReminder(kmRule, base, ctx({ currentOdo }))

  it('次回目安ODO = 最新記録のODO + 距離間隔', () => {
    const result = judge(11000)
    expect(result.nextDueOdo).toBe(15000)
    expect(result.remainingKm).toBe(4000)
    expect(result.status).toBe('ok')
    expect(result.dueBy).toBe('distance')
    expect(result.lastRecord).toEqual({ id: 'rec-1', date: '2026-01-01', odo: 10000 })
  })

  it('期間側は空になる(期間間隔が無いルール)', () => {
    const result = judge(11000)
    expect(result.nextDueDate).toBeNull()
    expect(result.remainingDays).toBeNull()
  })

  it('残りちょうど500kmは soon(境界を含む)', () => {
    expect(judge(14500).remainingKm).toBe(SOON_WITHIN_KM)
    expect(judge(14500).status).toBe('soon')
    expect(judge(14499).status).toBe('ok') // 残り501km
    expect(judge(14501).status).toBe('soon') // 残り499km
  })

  it('残り0km(ちょうど到達)は soon、1kmでも超えたら overdue', () => {
    expect(judge(15000).remainingKm).toBe(0)
    expect(judge(15000).status).toBe('soon')
    expect(judge(15001).remainingKm).toBe(-1)
    expect(judge(15001).status).toBe('overdue')
  })

  it('大きく超過していても overdue(残りはマイナスで返る)', () => {
    const result = judge(23000)
    expect(result.status).toBe('overdue')
    expect(result.remainingKm).toBe(-8000)
  })
})

// ---------------------------------------------------------------------------
// 期間のみのルール
// ---------------------------------------------------------------------------

describe('判定: 期間のみ', () => {
  const monthRule = rule({ maintenanceType: 'shaken', intervalMonths: 24 })
  const base = [record({ type: 'shaken', date: '2024-04-01', odo: 30000 })]
  const judge = (today: string) => judgeReminder(monthRule, base, ctx({ today, currentOdo: 40000 }))

  it('次回目安日 = 最新記録の日付 + 期間間隔', () => {
    const result = judge('2026-01-01')
    expect(result.nextDueDate).toBe('2026-04-01')
    expect(result.remainingDays).toBe(90)
    expect(result.status).toBe('ok')
    expect(result.dueBy).toBe('date')
  })

  it('距離側は空になる(距離間隔が無いルール。現在ODOが分かっていても)', () => {
    const result = judge('2026-01-01')
    expect(result.nextDueOdo).toBeNull()
    expect(result.remainingKm).toBeNull()
  })

  it('残りちょうど2週間は soon(境界を含む)', () => {
    expect(judge('2026-03-18').remainingDays).toBe(SOON_WITHIN_DAYS)
    expect(judge('2026-03-18').status).toBe('soon')
    expect(judge('2026-03-17').status).toBe('ok') // 残り15日
  })

  it('当日(残り0日)は soon、1日でも過ぎたら overdue', () => {
    expect(judge('2026-04-01').remainingDays).toBe(0)
    expect(judge('2026-04-01').status).toBe('soon')
    expect(judge('2026-04-02').remainingDays).toBe(-1)
    expect(judge('2026-04-02').status).toBe('overdue')
  })

  it('月末日が基点でも次回目安日が月末に丸められる(1/31 + 12ヶ月)', () => {
    const result = judgeReminder(
      rule({ maintenanceType: 'wiper', intervalMonths: 12 }),
      [record({ type: 'wiper', date: '2027-01-31' })],
      ctx({ today: '2028-02-01' }),
    )
    expect(result.nextDueDate).toBe('2028-01-31')
    expect(result.status).toBe('overdue')
  })

  it('うるう年をまたぐ期間計算(2/29 基点 + 12ヶ月 = 翌年 2/28)', () => {
    const result = judgeReminder(
      rule({ maintenanceType: 'legal_inspection', intervalMonths: 12 }),
      [record({ type: 'legal_inspection', date: '2024-02-29' })],
      ctx({ today: '2025-02-20' }),
    )
    expect(result.nextDueDate).toBe('2025-02-28')
    expect(result.remainingDays).toBe(8)
    expect(result.status).toBe('soon')
  })
})

// ---------------------------------------------------------------------------
// 距離・期間の両方(早く到達する方)
// ---------------------------------------------------------------------------

describe('判定: 距離と期間の両方', () => {
  const bothRule = rule({ intervalKm: 5000, intervalMonths: 6 })
  const base = [record({ date: '2026-01-01', odo: 10000 })]

  it('距離が先に来る場合は距離で判定する', () => {
    const result = judgeReminder(bothRule, base, ctx({ today: '2026-02-01', currentOdo: 14800 }))
    expect(result.remainingKm).toBe(200) // soon
    expect(result.remainingDays).toBe(150) // ok
    expect(result.status).toBe('soon')
    expect(result.dueBy).toBe('distance')
    // 両方の次回目安は表示用に返る
    expect(result.nextDueOdo).toBe(15000)
    expect(result.nextDueDate).toBe('2026-07-01')
  })

  it('期間が先に来る場合は期間で判定する', () => {
    const result = judgeReminder(bothRule, base, ctx({ today: '2026-06-25', currentOdo: 11000 }))
    expect(result.remainingKm).toBe(4000) // ok
    expect(result.remainingDays).toBe(6) // soon
    expect(result.status).toBe('soon')
    expect(result.dueBy).toBe('date')
  })

  it('片方が超過していれば overdue(重い方のステータスになる)', () => {
    const result = judgeReminder(bothRule, base, ctx({ today: '2026-02-01', currentOdo: 16000 }))
    expect(result.remainingKm).toBe(-1000)
    expect(result.remainingDays).toBe(150)
    expect(result.status).toBe('overdue')
    expect(result.dueBy).toBe('distance')
  })

  it('両方に余裕があれば ok', () => {
    const result = judgeReminder(bothRule, base, ctx({ today: '2026-02-01', currentOdo: 11000 }))
    expect(result.status).toBe('ok')
  })

  it('両方が超過していれば overdue(より深く超過した方が dueBy)', () => {
    const result = judgeReminder(bothRule, base, ctx({ today: '2026-08-01', currentOdo: 16000 }))
    expect(result.status).toBe('overdue')
    expect(result.remainingKm).toBe(-1000) // しきい値比 -2.0
    expect(result.remainingDays).toBe(-31) // しきい値比 -2.2 → こちらが深い
    expect(result.dueBy).toBe('date')
  })
})

// ---------------------------------------------------------------------------
// 判定できないケース(§6.2 の明示的な定義)
// ---------------------------------------------------------------------------

describe('判定: 判定不可(unknown)', () => {
  it('同項目の記録が1件も無ければ unknown / no_record(基点が無い)', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000, intervalMonths: 6 }),
      [record({ type: 'tire_change' })], // 別種別の記録しかない
      ctx({ currentOdo: 20000 }),
    )
    expect(result.status).toBe('unknown')
    expect(result.reason).toBe('no_record')
    expect(result.lastRecord).toBeNull()
    expect(result.nextDueOdo).toBeNull()
    expect(result.nextDueDate).toBeNull()
    expect(result.dueBy).toBeNull()
  })

  it('記録が1件も無い場合も unknown / no_record', () => {
    const result = judgeReminder(rule({ intervalKm: 5000 }), [], ctx())
    expect(result.status).toBe('unknown')
    expect(result.reason).toBe('no_record')
  })

  it('距離だけのルールで現在ODOが不明なら unknown / no_odo', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000 }),
      [record({ odo: 10000 })],
      ctx({ currentOdo: null }),
    )
    expect(result.status).toBe('unknown')
    expect(result.reason).toBe('no_odo')
    expect(result.remainingKm).toBeNull()
    // 次回目安ODO自体は表示できる(「次回 15,000km」)
    expect(result.nextDueOdo).toBe(15000)
    expect(result.lastRecord).not.toBeNull()
  })

  it('現在ODOが不明でも期間間隔があれば期間だけで判定する', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000, intervalMonths: 6 }),
      [record({ date: '2026-01-01', odo: 10000 })],
      ctx({ today: '2026-06-30', currentOdo: null }),
    )
    expect(result.status).toBe('soon')
    expect(result.dueBy).toBe('date')
    expect(result.remainingKm).toBeNull()
    expect(result.remainingDays).toBe(1)
    expect(result.reason).toBeUndefined()
  })

  it('距離・期間のどちらも無いルールは unknown / no_interval', () => {
    const result = judgeReminder(rule(), [record()], ctx())
    expect(result.status).toBe('unknown')
    expect(result.reason).toBe('no_interval')
  })

  it('0以下の間隔は未設定として扱う(壊れたデータの防御)', () => {
    const result = judgeReminder(rule({ intervalKm: 0, intervalMonths: 0 }), [record()], ctx())
    expect(result.reason).toBe('no_interval')
  })
})

// ---------------------------------------------------------------------------
// 車検の基点フォールバック(設計書 S-01「例外: 車検」/ 申し送り#7)
//   優先順: ①同項目のメンテ記録(+間隔)→ ②車両の inspectionExpiry → ③ unknown
// ---------------------------------------------------------------------------

describe('判定: 車検の満了日フォールバック', () => {
  /** 既定の車検ルール(§6.2: 24ヶ月のみ) */
  const shakenRule = (over: Partial<ReminderRuleForCalc> = {}) =>
    rule({ id: 'rule-shaken', maintenanceType: 'shaken', intervalMonths: 24, ...over })

  const today = '2026-11-28'

  it('記録が無くても満了日が先なら ok(まだ余裕がある)', () => {
    const result = judgeReminder(
      shakenRule(),
      [],
      ctx({ today, inspectionExpiry: '2027-03-31' }),
    )
    expect(result.status).toBe('ok')
    expect(result.basis).toBe('inspection_expiry')
    expect(result.reason).toBeUndefined()
    expect(result.lastRecord).toBeNull()
    expect(result.nextDueDate).toBe('2027-03-31')
    expect(result.remainingDays).toBe(123)
    expect(result.dueBy).toBe('date')
    // 基点ODOが無いので距離側は出せない
    expect(result.nextDueOdo).toBeNull()
    expect(result.remainingKm).toBeNull()
  })

  it('満了日が2週間以内なら soon', () => {
    const result = judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: '2026-12-10' }))
    expect(result.status).toBe('soon')
    expect(result.basis).toBe('inspection_expiry')
    expect(result.remainingDays).toBe(12)
  })

  it('残りちょうど14日は soon / 当日(残り0日)も soon(境界は記録由来と同じ)', () => {
    expect(
      judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: '2026-12-12' })),
    ).toMatchObject({ status: 'soon', remainingDays: SOON_WITHIN_DAYS })
    expect(
      judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: today })),
    ).toMatchObject({ status: 'soon', remainingDays: 0 })
  })

  it('満了日が過去なら overdue(車検切れ)', () => {
    const result = judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: '2026-09-30' }))
    expect(result.status).toBe('overdue')
    expect(result.basis).toBe('inspection_expiry')
    expect(result.remainingDays).toBe(-59)
    expect(result.dueBy).toBe('date')
  })

  it('満了日は期限そのもの — intervalMonths を加算しない', () => {
    const result = judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: '2026-12-10' }))
    // 24ヶ月を足して 2028-12-10 にしてはいけない
    expect(result.nextDueDate).toBe('2026-12-10')
  })

  it('車検のメンテ記録があれば記録を優先する(満了日の更新漏れに引きずられない)', () => {
    const result = judgeReminder(
      shakenRule(),
      [record({ id: 'rec-shaken', type: 'shaken', date: '2026-05-01', odo: 50000 })],
      // 満了日だけ見れば soon だが、記録(2026-05-01 + 24ヶ月)が基点になるので ok
      ctx({ today, inspectionExpiry: '2026-12-10' }),
    )
    expect(result.status).toBe('ok')
    expect(result.basis).toBe('record')
    expect(result.lastRecord).toMatchObject({ id: 'rec-shaken', date: '2026-05-01' })
    expect(result.nextDueDate).toBe('2028-05-01')
  })

  it('記録も満了日も無ければ unknown / no_record のまま', () => {
    for (const expiry of [undefined, null]) {
      const result = judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: expiry }))
      expect(result.status).toBe('unknown')
      expect(result.reason).toBe('no_record')
      expect(result.basis).toBeNull()
      expect(result.nextDueDate).toBeNull()
    }
  })

  it('不正な日付の満了日は代用しない(unknown / no_record)', () => {
    for (const expiry of ['', '2026-13-01', '2026-02-30', '2026/12/10']) {
      const result = judgeReminder(shakenRule(), [], ctx({ today, inspectionExpiry: expiry }))
      expect(result.status).toBe('unknown')
      expect(result.reason).toBe('no_record')
    }
  })

  it('車検以外の種別は満了日の影響を受けない(記録が無ければ unknown)', () => {
    const otherTypes = ['oil_change', 'legal_inspection', 'tire_change', 'battery'] as const
    for (const maintenanceType of otherTypes) {
      const result = judgeReminder(
        rule({ maintenanceType, intervalMonths: 12 }),
        [],
        ctx({ today, inspectionExpiry: '2026-09-30' }),
      )
      expect(result.status).toBe('unknown')
      expect(result.reason).toBe('no_record')
      expect(result.basis).toBeNull()
    }
  })

  it('ユーザー追加項目も満了日の影響を受けない', () => {
    const result = judgeReminder(
      rule({ maintenanceType: 'other', customItemId: 'item-1', intervalMonths: 12 }),
      [],
      ctx({ today, inspectionExpiry: '2026-09-30' }),
    )
    expect(result.status).toBe('unknown')
    expect(result.reason).toBe('no_record')
  })

  it('距離間隔も設定されていても満了日由来なら期間だけで判定する', () => {
    const result = judgeReminder(
      shakenRule({ intervalKm: 100000 }),
      [],
      ctx({ today, currentOdo: 50000, inspectionExpiry: '2026-12-10' }),
    )
    expect(result.status).toBe('soon')
    expect(result.dueBy).toBe('date')
    expect(result.nextDueOdo).toBeNull()
    expect(result.remainingKm).toBeNull()
  })

  it('距離・期間の両方を設定した車検ルールは、記録があれば従来どおり両軸で判定する', () => {
    const result = judgeReminder(
      shakenRule({ intervalKm: 10000 }),
      [record({ type: 'shaken', date: '2026-05-01', odo: 50000 })],
      ctx({ today, currentOdo: 59800, inspectionExpiry: '2026-12-10' }),
    )
    expect(result.basis).toBe('record')
    expect(result.nextDueOdo).toBe(60000)
    expect(result.remainingKm).toBe(200)
    expect(result.nextDueDate).toBe('2028-05-01')
    expect(result.status).toBe('soon')
    expect(result.dueBy).toBe('distance')
  })

  it('一括判定でも満了日が使われる(ホームの警告に車検が出る)', () => {
    const judgements = evaluateReminders(
      [shakenRule(), rule({ id: 'rule-oil', intervalKm: 5000, intervalMonths: 6 })],
      [],
      ctx({ today, currentOdo: 50000, inspectionExpiry: '2026-09-30' }),
    )
    const shaken = judgements.find((j) => j.targetKey === 'builtin:shaken')
    expect(shaken).toMatchObject({ status: 'overdue', basis: 'inspection_expiry' })
    // 車検以外は記録が無いので未記録のまま。警告は車検の1件だけ
    expect(summarizeReminders(judgements)).toMatchObject({ overdue: 1, unknown: 1, alerts: 1 })
    // 緊急度順の先頭(= ホームに出る候補)が車検になる
    expect(judgements[0].targetKey).toBe('builtin:shaken')
  })
})

// ---------------------------------------------------------------------------
// 基点に選ぶ記録
// ---------------------------------------------------------------------------

describe('判定: 基点に選ぶ記録', () => {
  it('同項目の記録が複数あれば最新(日付が後)のものを基点にする', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000 }),
      [
        record({ id: 'old', date: '2025-06-01', odo: 5000 }),
        record({ id: 'new', date: '2026-01-01', odo: 10000 }),
        record({ id: 'mid', date: '2025-09-01', odo: 7000 }),
      ],
      ctx({ currentOdo: 12000 }),
    )
    expect(result.lastRecord?.id).toBe('new')
    expect(result.nextDueOdo).toBe(15000)
  })

  it('同日に複数件あればODOが大きい方を基点にする', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000 }),
      [
        record({ id: 'a', date: '2026-01-01', odo: 10000 }),
        record({ id: 'b', date: '2026-01-01', odo: 10200 }),
      ],
      ctx({ currentOdo: 12000 }),
    )
    expect(result.lastRecord?.id).toBe('b')
    expect(result.nextDueOdo).toBe(15200)
  })

  it('同日・同ODOなら createdAt が後のものを基点にする', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000 }),
      [
        record({ id: 'a', date: '2026-01-01', odo: 10000, createdAt: '2026-01-01T10:00:00.000Z' }),
        record({ id: 'b', date: '2026-01-01', odo: 10000, createdAt: '2026-01-01T12:00:00.000Z' }),
      ],
      ctx({ currentOdo: 12000 }),
    )
    expect(result.lastRecord?.id).toBe('b')
  })
})

// ---------------------------------------------------------------------------
// ユーザー追加項目(§5.3b)
// ---------------------------------------------------------------------------

describe('判定: ユーザー追加項目', () => {
  const beltRule = rule({ id: 'r-belt', maintenanceType: 'other', customItemId: 'item-belt', intervalKm: 50000 })
  const padRule = rule({ id: 'r-pad', maintenanceType: 'other', customItemId: 'item-pad', intervalKm: 20000 })

  it('「その他」に複数の項目が混在しても項目ごとに別々に判定される', () => {
    const records = [
      record({ id: 'belt', type: 'other', customItemId: 'item-belt', date: '2024-01-01', odo: 40000 }),
      record({ id: 'pad', type: 'other', customItemId: 'item-pad', date: '2026-01-01', odo: 80000 }),
    ]
    const results = evaluateReminders([beltRule, padRule], records, ctx({ currentOdo: 89800 }))
    const belt = results.find((r) => r.ruleId === 'r-belt')!
    const pad = results.find((r) => r.ruleId === 'r-pad')!
    expect(belt.lastRecord?.id).toBe('belt')
    expect(belt.nextDueOdo).toBe(90000) // 40000 + 50000
    expect(belt.remainingKm).toBe(200)
    expect(belt.status).toBe('soon')
    expect(pad.lastRecord?.id).toBe('pad')
    expect(pad.nextDueOdo).toBe(100000) // 80000 + 20000
    expect(pad.remainingKm).toBe(10200)
    expect(pad.status).toBe('ok')
  })

  it('項目IDが違う記録ではリマインダーがリセットされない', () => {
    const results = evaluateReminders(
      [beltRule],
      [record({ type: 'other', customItemId: 'item-pad', date: '2026-01-01', odo: 80000 })],
      ctx({ currentOdo: 85000 }),
    )
    expect(results[0].status).toBe('unknown')
    expect(results[0].reason).toBe('no_record')
  })

  it('分類なしの「その他」(項目ID無し)は項目のリマインダーに紐付かない', () => {
    const results = evaluateReminders(
      [beltRule],
      [record({ type: 'other', typeLabel: 'ベルト交換', date: '2026-01-01', odo: 80000 })],
      ctx({ currentOdo: 85000 }),
    )
    expect(results[0].reason).toBe('no_record')
  })

  it('項目のリマインダーは既定種別の記録では満たされない', () => {
    const results = evaluateReminders(
      [beltRule],
      [record({ type: 'oil_change', date: '2026-01-01', odo: 80000 })],
      ctx({ currentOdo: 85000 }),
    )
    expect(results[0].reason).toBe('no_record')
  })

  it('項目の記録で判定がリセットされる(超過 → ok)', () => {
    const overdue = evaluateReminders(
      [beltRule],
      [record({ type: 'other', customItemId: 'item-belt', date: '2020-01-01', odo: 10000 })],
      ctx({ currentOdo: 85000 }),
    )
    expect(overdue[0].status).toBe('overdue')

    const reset = evaluateReminders(
      [beltRule],
      [
        record({ id: 'old', type: 'other', customItemId: 'item-belt', date: '2020-01-01', odo: 10000 }),
        record({ id: 'new', type: 'other', customItemId: 'item-belt', date: '2026-01-01', odo: 85000 }),
      ],
      ctx({ currentOdo: 85000 }),
    )
    expect(reset[0].status).toBe('ok')
    expect(reset[0].lastRecord?.id).toBe('new')
  })
})

// ---------------------------------------------------------------------------
// evaluateReminders(一括判定・絞り込み・並び)
// ---------------------------------------------------------------------------

describe('evaluateReminders', () => {
  it('無効化されたルールは判定対象外(結果に含まれない)', () => {
    const results = evaluateReminders(
      [
        rule({ id: 'on', intervalKm: 5000, isEnabled: true }),
        rule({ id: 'off', maintenanceType: 'shaken', intervalMonths: 24, isEnabled: false }),
      ],
      [record({ odo: 10000 }), record({ type: 'shaken', date: '2020-01-01', odo: 5000 })],
      ctx({ currentOdo: 20000 }),
    )
    expect(results.map((r) => r.ruleId)).toEqual(['on'])
  })

  it('無効化ルールでも judgeReminder を直接呼べば判定できる(S-10 のプレビュー用)', () => {
    const result = judgeReminder(
      rule({ intervalKm: 5000, isEnabled: false }),
      [record({ odo: 10000 })],
      ctx({ currentOdo: 20000 }),
    )
    expect(result.status).toBe('overdue')
  })

  it('他車両のルールは判定しない', () => {
    const results = evaluateReminders(
      [
        rule({ id: 'v1-rule', vehicleId: 'v1', intervalKm: 5000 }),
        rule({ id: 'v2-rule', vehicleId: 'v2', intervalKm: 5000 }),
      ],
      [record({ vehicleId: 'v1', odo: 10000 })],
      ctx({ vehicleId: 'v1', currentOdo: 12000 }),
    )
    expect(results.map((r) => r.ruleId)).toEqual(['v1-rule'])
  })

  it('他車両の記録を基点にしない(車両が混ざらない)', () => {
    const results = evaluateReminders(
      [rule({ vehicleId: 'v1', intervalKm: 5000 })],
      [record({ id: 'other-car', vehicleId: 'v2', date: '2026-01-01', odo: 10000 })],
      ctx({ vehicleId: 'v1', currentOdo: 12000 }),
    )
    expect(results[0].status).toBe('unknown')
    expect(results[0].reason).toBe('no_record')
  })

  it('同じ種別でも車両ごとに別々の記録で判定される', () => {
    const rules = [
      rule({ id: 'r-v1', vehicleId: 'v1', intervalKm: 5000 }),
      rule({ id: 'r-v2', vehicleId: 'v2', intervalKm: 5000 }),
    ]
    const records = [
      record({ id: 'm-v1', vehicleId: 'v1', date: '2026-01-01', odo: 10000 }),
      record({ id: 'm-v2', vehicleId: 'v2', date: '2026-01-01', odo: 60000 }),
    ]
    const v1 = evaluateReminders(rules, records, ctx({ vehicleId: 'v1', currentOdo: 14000 }))
    const v2 = evaluateReminders(rules, records, ctx({ vehicleId: 'v2', currentOdo: 64000 }))
    expect(v1[0].lastRecord?.id).toBe('m-v1')
    expect(v1[0].nextDueOdo).toBe(15000)
    expect(v2[0].lastRecord?.id).toBe('m-v2')
    expect(v2[0].nextDueOdo).toBe(65000)
  })

  it('緊急度の高い順に並ぶ(overdue → soon → ok → unknown)', () => {
    const rules = [
      rule({ id: 'ok', maintenanceType: 'oil_change', intervalKm: 5000 }),
      rule({ id: 'unknown', maintenanceType: 'battery', intervalMonths: 36 }),
      rule({ id: 'overdue', maintenanceType: 'shaken', intervalMonths: 24 }),
      rule({ id: 'soon', maintenanceType: 'wiper', intervalMonths: 12 }),
    ]
    const records = [
      record({ type: 'oil_change', date: '2026-01-01', odo: 10000 }),
      record({ type: 'shaken', date: '2023-01-01', odo: 5000 }),
      record({ type: 'wiper', date: '2025-01-10', odo: 8000 }),
      // battery の記録は無い → unknown
    ]
    const results = evaluateReminders(rules, records, ctx({ today: '2026-01-01', currentOdo: 11000 }))
    expect(results.map((r) => r.ruleId)).toEqual(['overdue', 'soon', 'ok', 'unknown'])
  })

  it('同じステータス内は期限に近い順に並ぶ', () => {
    const rules = [
      rule({ id: 'far', maintenanceType: 'oil_change', intervalKm: 5000 }),
      rule({ id: 'near', maintenanceType: 'tire_rotation', intervalKm: 5000 }),
    ]
    const records = [
      record({ type: 'oil_change', date: '2026-01-01', odo: 10000 }), // 残り 300km
      record({ type: 'tire_rotation', date: '2026-01-01', odo: 9800 }), // 残り 100km
    ]
    const results = evaluateReminders(rules, records, ctx({ currentOdo: 14700 }))
    expect(results.map((r) => r.ruleId)).toEqual(['near', 'far'])
    expect(results.every((r) => r.status === 'soon')).toBe(true)
  })

  it('compareReminderUrgency は単体でも使える(UIの再ソート用)', () => {
    const judgements = evaluateReminders(
      [
        rule({ id: 'a', maintenanceType: 'oil_change', intervalKm: 5000 }),
        rule({ id: 'b', maintenanceType: 'tire_rotation', intervalKm: 5000 }),
      ],
      [
        record({ type: 'oil_change', date: '2026-01-01', odo: 10000 }),
        record({ type: 'tire_rotation', date: '2026-01-01', odo: 9000 }),
      ],
      ctx({ currentOdo: 11000 }),
    )
    const reversed = [...judgements].reverse().sort(compareReminderUrgency)
    expect(reversed.map((r) => r.ruleId)).toEqual(judgements.map((r) => r.ruleId))
  })

  it('ルールが無ければ空配列', () => {
    expect(evaluateReminders([], [record()], ctx())).toEqual([])
  })
})

describe('summarizeReminders', () => {
  it('ステータス別の件数と注意件数(overdue + soon)を数える', () => {
    const rules = [
      rule({ id: 'overdue', maintenanceType: 'shaken', intervalMonths: 24 }),
      rule({ id: 'soon', maintenanceType: 'wiper', intervalMonths: 12 }),
      rule({ id: 'ok', maintenanceType: 'oil_change', intervalKm: 5000 }),
      rule({ id: 'unknown', maintenanceType: 'battery', intervalMonths: 36 }),
    ]
    const records = [
      record({ type: 'shaken', date: '2023-01-01', odo: 5000 }),
      record({ type: 'wiper', date: '2025-01-10', odo: 8000 }),
      record({ type: 'oil_change', date: '2026-01-01', odo: 10000 }),
    ]
    const summary = summarizeReminders(
      evaluateReminders(rules, records, ctx({ today: '2026-01-01', currentOdo: 11000 })),
    )
    expect(summary).toEqual({ overdue: 1, soon: 1, ok: 1, unknown: 1, alerts: 2 })
  })

  it('空の判定結果はすべて0', () => {
    expect(summarizeReminders([])).toEqual({ overdue: 0, soon: 0, ok: 0, unknown: 0, alerts: 0 })
  })
})

// ---------------------------------------------------------------------------
// 既定値表(§6.2)
// ---------------------------------------------------------------------------

describe('DEFAULT_REMINDER_RULES', () => {
  it('§6.2 の既定値表どおり(7項目)', () => {
    expect(DEFAULT_REMINDER_RULES).toEqual([
      { maintenanceType: 'oil_change', intervalKm: 5000, intervalMonths: 6 },
      { maintenanceType: 'oil_filter', intervalKm: 10000, intervalMonths: 12 },
      { maintenanceType: 'tire_rotation', intervalKm: 5000 },
      { maintenanceType: 'shaken', intervalMonths: 24 },
      { maintenanceType: 'legal_inspection', intervalMonths: 12 },
      { maintenanceType: 'battery', intervalMonths: 36 },
      { maintenanceType: 'wiper', intervalMonths: 12 },
    ])
  })

  it('既定ルールはどれも距離・期間のどちらかを持つ(判定不可にならない)', () => {
    for (const r of DEFAULT_REMINDER_RULES) {
      expect(r.intervalKm !== undefined || r.intervalMonths !== undefined).toBe(true)
    }
  })
})
