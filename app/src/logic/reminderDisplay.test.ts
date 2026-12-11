/**
 * リマインダー表示ロジックのテスト(F-12 / S-01・S-10 の文言と優先順)
 * 参照: docs/design/デザインガイド.md 5.16.5 / docs/design/画面設計書.md S-01「どの1件を出すか」
 */
import { describe, expect, it } from 'vitest'
import type { MaintenanceType } from '../types/models'
import type { ReminderJudgement, ReminderStatus, ReminderUnknownReason } from './reminder'
import { summarizeReminders } from './reminder'
import {
  compareHomePriority,
  formatLastDone,
  formatOverdueDays,
  formatReminderInterval,
  formatReminderIntervalLine,
  formatReminderNextDue,
  formatReminderRemaining,
  homeAlerts,
  judgementIntervalDays,
  judgementIntervalKm,
  overageRatio,
  pickHomeReminder,
  reminderBarActionLabel,
  reminderBasisNote,
  reminderCountParts,
  reminderUnknownText,
  REMINDER_DUE_NOW_TEXT,
} from './reminderDisplay'
import { availableBuiltinTargets, availableItemPresets, itemPresetsFor } from './reminderPresets'

/** 判定結果のテスト用ファクトリ(必要なフィールドだけ上書きする) */
function judgement(over: Partial<ReminderJudgement> & { status: ReminderStatus }): ReminderJudgement {
  const type: MaintenanceType = over.target?.type ?? 'oil_change'
  return {
    ruleId: 'rule-1',
    targetKey: `builtin:${type}`,
    target: { type },
    basis: 'record',
    lastRecord: { id: 'rec-1', date: '2026-01-01', odo: 40000 },
    nextDueOdo: null,
    remainingKm: null,
    nextDueDate: null,
    remainingDays: null,
    dueBy: null,
    ...over,
  }
}

/** 距離だけのルールの判定結果(間隔 intervalKm・残り remainingKm) */
const distanceJudgement = (
  status: ReminderStatus,
  intervalKm: number,
  remainingKm: number,
  type: MaintenanceType = 'oil_change',
): ReminderJudgement =>
  judgement({
    status,
    target: { type },
    targetKey: `builtin:${type}`,
    nextDueOdo: 40000 + intervalKm,
    remainingKm,
    dueBy: 'distance',
  })

/** 期間だけのルールの判定結果(間隔 months・残り remainingDays) */
const dateJudgement = (
  status: ReminderStatus,
  months: number,
  remainingDays: number,
  type: MaintenanceType = 'shaken',
): ReminderJudgement =>
  judgement({
    status,
    target: { type },
    targetKey: `builtin:${type}`,
    // 2026-01-01 + months(月末丸めなしの単純ケースを選ぶ)
    nextDueDate: `${2026 + Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, '0')}-01`,
    remainingDays,
    dueBy: 'date',
  })

describe('formatOverdueDays(超過日数の丸め・5.16.5)', () => {
  it('1〜59日は日で表す', () => {
    expect(formatOverdueDays(1)).toBe('1日')
    expect(formatOverdueDays(18)).toBe('18日')
    expect(formatOverdueDays(59)).toBe('59日')
  })

  it('60〜364日は30日=1ヶ月で切り捨てる', () => {
    expect(formatOverdueDays(60)).toBe('2ヶ月')
    expect(formatOverdueDays(100)).toBe('3ヶ月')
    expect(formatOverdueDays(364)).toBe('12ヶ月')
  })

  it('365日以上は年+ヶ月。ヶ月が0なら年だけ', () => {
    expect(formatOverdueDays(365)).toBe('1年')
    expect(formatOverdueDays(425)).toBe('1年2ヶ月')
    expect(formatOverdueDays(730)).toBe('2年')
  })
})

describe('formatReminderRemaining(残り・超過の文言)', () => {
  it('距離の残りは3桁区切りで「あと ◯km」', () => {
    expect(formatReminderRemaining(distanceJudgement('soon', 5000, 320), 'home')).toBe('あと 320km')
    expect(formatReminderRemaining(distanceJudgement('ok', 10000, 4200), 'list')).toBe('あと 4,200km')
  })

  it('期間の残りは「あと ◯日」', () => {
    expect(formatReminderRemaining(dateJudgement('soon', 24, 12), 'home')).toBe('あと 12日')
  })

  it('超過は「◯km 超過」「◯日 超過」', () => {
    expect(formatReminderRemaining(distanceJudgement('overdue', 5000, -1200), 'home')).toBe(
      '1,200km 超過',
    )
    expect(formatReminderRemaining(dateJudgement('overdue', 24, -18), 'home')).toBe('18日 超過')
  })

  it('超過日数が長いときは丸めた表記を使う', () => {
    expect(formatReminderRemaining(dateJudgement('overdue', 24, -425), 'home')).toBe('1年2ヶ月 超過')
  })

  it('残り0(ちょうど期限)は「期限に到達」。「0km 超過」とは書かない', () => {
    expect(formatReminderRemaining(distanceJudgement('soon', 5000, 0), 'home')).toBe(
      REMINDER_DUE_NOW_TEXT,
    )
    expect(formatReminderRemaining(dateJudgement('soon', 6, 0), 'list')).toBe(REMINDER_DUE_NOW_TEXT)
  })

  it('両方超過なら「/」で連結して「超過」は1回だけ', () => {
    const both = judgement({
      status: 'overdue',
      nextDueOdo: 45000,
      remainingKm: -1200,
      nextDueDate: '2026-07-01',
      remainingDays: -18,
      dueBy: 'distance',
    })
    expect(formatReminderRemaining(both, 'home')).toBe('1,200km / 18日 超過')
  })

  it('overdue は超過している側だけを出す(残っている側は併記しない)', () => {
    const mixed = judgement({
      status: 'overdue',
      nextDueOdo: 45000,
      remainingKm: 4000,
      nextDueDate: '2026-07-01',
      remainingDays: -18,
      dueBy: 'date',
    })
    expect(formatReminderRemaining(mixed, 'home')).toBe('18日 超過')
    expect(formatReminderRemaining(mixed, 'list')).toBe('18日 超過')
  })

  it('ホームは soon を立てている側だけ・S-10 は両側を併記する', () => {
    const mixed = judgement({
      status: 'soon',
      nextDueOdo: 45000,
      remainingKm: 4000,
      nextDueDate: '2026-07-01',
      remainingDays: 3,
      dueBy: 'date',
    })
    expect(formatReminderRemaining(mixed, 'home')).toBe('あと 3日')
    expect(formatReminderRemaining(mixed, 'list')).toBe('あと 4,000km / 3日')
  })

  it('両方 soon のときはホームでも併記する', () => {
    const both = judgement({
      status: 'soon',
      nextDueOdo: 45000,
      remainingKm: 420,
      nextDueDate: '2026-07-01',
      remainingDays: 10,
      dueBy: 'distance',
    })
    expect(formatReminderRemaining(both, 'home')).toBe('あと 420km / 10日')
  })

  it('しきい値の境界(残り500km・残り14日)も soon として扱う', () => {
    const km = judgement({
      status: 'soon',
      nextDueOdo: 45000,
      remainingKm: 500,
      nextDueDate: '2027-01-01',
      remainingDays: 200,
      dueBy: 'distance',
    })
    expect(formatReminderRemaining(km, 'home')).toBe('あと 500km')
    const day = judgement({
      status: 'soon',
      nextDueOdo: 45000,
      remainingKm: 4000,
      nextDueDate: '2026-07-01',
      remainingDays: 14,
      dueBy: 'date',
    })
    expect(formatReminderRemaining(day, 'home')).toBe('あと 14日')
  })

  it('ok は S-10 で両側を併記する', () => {
    const ok = judgement({
      status: 'ok',
      nextDueOdo: 54000,
      remainingKm: 4200,
      nextDueDate: '2027-06-01',
      remainingDays: 198,
      dueBy: 'distance',
    })
    expect(formatReminderRemaining(ok, 'list')).toBe('あと 4,200km / 198日')
  })

  it('未記録(unknown)は理由ごとの説明文を返す', () => {
    expect(formatReminderRemaining(judgement({ status: 'unknown', reason: 'no_record' }), 'list')).toBe(
      '前回の実施を記録すると次回目安が出ます',
    )
    expect(
      formatReminderRemaining(
        judgement({ status: 'unknown', reason: 'no_odo', nextDueOdo: 45000 }),
        'list',
      ),
    ).toBe('給油を記録すると残りの距離が分かります')
  })

  it('reminderUnknownText は理由なしを「記録なし」として扱う', () => {
    const cases: [ReminderUnknownReason | undefined, string][] = [
      ['no_record', '前回の実施を記録すると次回目安が出ます'],
      ['no_odo', '給油を記録すると残りの距離が分かります'],
      ['no_interval', '距離・期間のどちらも設定されていません'],
      [undefined, '前回の実施を記録すると次回目安が出ます'],
    ]
    for (const [reason, text] of cases) expect(reminderUnknownText(reason)).toBe(text)
  })
})

describe('間隔・次回目安の文言', () => {
  it('間隔は片方なら単独・両方なら中黒で連結', () => {
    expect(formatReminderInterval({ intervalKm: 5000 })).toBe('5,000kmごと')
    expect(formatReminderInterval({ intervalMonths: 24 })).toBe('24ヶ月ごと')
    expect(formatReminderInterval({ intervalKm: 5000, intervalMonths: 6 })).toBe(
      '5,000km・6ヶ月ごと',
    )
  })

  it('間隔が両方未設定なら「間隔未設定」', () => {
    expect(formatReminderInterval({})).toBe('間隔未設定')
    expect(formatReminderInterval({ intervalKm: null, intervalMonths: null })).toBe('間隔未設定')
  })

  it('次回目安は距離・日付・両方で書き分ける', () => {
    expect(formatReminderNextDue(distanceJudgement('soon', 5000, 320))).toBe('次回 45,000km')
    expect(formatReminderNextDue(dateJudgement('soon', 10, 12))).toBe('次回 2026/11/01')
    const both = judgement({
      status: 'soon',
      nextDueOdo: 48200,
      remainingKm: 320,
      nextDueDate: '2027-02-14',
      remainingDays: 100,
    })
    expect(formatReminderNextDue(both)).toBe('次回 48,200km / 2027/02/14')
  })

  it('基点が無ければ次回目安は出せない(null)', () => {
    expect(formatReminderNextDue(judgement({ status: 'unknown', reason: 'no_record' }))).toBeNull()
  })

  it('S-10 の行3は次回目安が無いとき間隔だけにする', () => {
    const unknown = judgement({ status: 'unknown', reason: 'no_record' })
    expect(formatReminderIntervalLine({ intervalMonths: 36 }, unknown)).toBe('36ヶ月ごと')
    expect(
      formatReminderIntervalLine(
        { intervalKm: 5000, intervalMonths: 6 },
        judgement({
          status: 'soon',
          nextDueOdo: 48200,
          remainingKm: 320,
          nextDueDate: '2027-02-14',
          remainingDays: 100,
        }),
      ),
    ).toBe('5,000km・6ヶ月ごと ・ 次回 48,200km / 2027/02/14')
  })

  it('オフの行(判定なし)は間隔だけを出す', () => {
    expect(formatReminderIntervalLine({ intervalKm: 5000 }, null)).toBe('5,000kmごと')
  })

  it('前回の実施は「日付 ・ ODO」', () => {
    expect(formatLastDone({ date: '2026-05-12', odo: 43200 })).toBe('2026/05/12 ・ 43,200km')
    expect(formatLastDone(null)).toBeNull()
  })
})

describe('基点の補足(車検満了日の代用・S-01 の例外)', () => {
  it('満了日由来の判定には「車検証の満了日から」を添えられる', () => {
    const j = judgement({
      status: 'soon',
      target: { type: 'shaken' },
      targetKey: 'builtin:shaken',
      basis: 'inspection_expiry',
      lastRecord: null,
      nextDueDate: '2026-12-01',
      remainingDays: 10,
      dueBy: 'date',
    })
    expect(reminderBasisNote(j)).toBe('車検証の満了日から')
    // 期限・残りの文言は記録由来と同じ経路で出る(UI側に分岐を増やさない)
    expect(formatReminderNextDue(j)).toBe('次回 2026/12/01')
    expect(formatReminderRemaining(j, 'list')).toBe('あと 10日')
    // S-10 の行3: 次回日は間隔から計算したものではないので出典を添える
    expect(formatReminderIntervalLine({ intervalMonths: 24 }, j)).toBe(
      '24ヶ月ごと ・ 次回 2026/12/01(車検証の満了日から)',
    )
  })

  it('記録由来・判定不可では補足しない', () => {
    expect(reminderBasisNote(dateJudgement('soon', 24, 10))).toBeNull()
    expect(
      reminderBasisNote(judgement({ status: 'unknown', reason: 'no_record', basis: null })),
    ).toBeNull()
  })
})

describe('件数サマリ', () => {
  it('0件の種類は省略する', () => {
    const summary = summarizeReminders([
      judgement({ status: 'overdue', remainingKm: -100, nextDueOdo: 45000 }),
      judgement({ status: 'unknown', reason: 'no_record' }),
      judgement({ status: 'unknown', reason: 'no_record' }),
    ])
    expect(reminderCountParts(summary).map((p) => p.text)).toEqual(['超過 1件', '未記録 2件'])
  })

  it('全部0なら空配列(行ごと非表示)', () => {
    expect(reminderCountParts(summarizeReminders([judgement({ status: 'ok' })]))).toEqual([])
  })

  it('S-09 では未記録を数に出さない', () => {
    const summary = summarizeReminders([
      judgement({ status: 'soon', remainingKm: 100, nextDueOdo: 45000 }),
      judgement({ status: 'unknown', reason: 'no_record' }),
    ])
    expect(reminderCountParts(summary, { includeUnknown: false }).map((p) => p.text)).toEqual([
      'そろそろ 1件',
    ])
  })
})

describe('ホームに出す1件の決定(S-01)', () => {
  it('ok と unknown はホームの候補にしない(件数にも数えない)', () => {
    const list = [
      judgement({ status: 'ok' }),
      judgement({ status: 'unknown', reason: 'no_record' }),
      distanceJudgement('soon', 5000, 320),
    ]
    expect(homeAlerts(list)).toHaveLength(1)
    expect(pickHomeReminder(list)?.status).toBe('soon')
  })

  it('該当0件なら null(バーを描かない)', () => {
    expect(pickHomeReminder([judgement({ status: 'ok' })])).toBeNull()
    expect(pickHomeReminder([])).toBeNull()
  })

  it('overdue を soon より先に出す', () => {
    const soon = distanceJudgement('soon', 5000, 10, 'oil_change')
    const overdue = dateJudgement('overdue', 24, -1, 'battery')
    expect(pickHomeReminder([soon, overdue])?.target.type).toBe('battery')
  })

  it('同ステータス内は法定項目(車検 → 法定点検)を優先する', () => {
    const oil = distanceJudgement('overdue', 5000, -4000, 'oil_change')
    const shaken = dateJudgement('overdue', 24, -1, 'shaken')
    const legal = dateJudgement('overdue', 12, -200, 'legal_inspection')
    expect(pickHomeReminder([oil, legal, shaken])?.target.type).toBe('shaken')
    expect(pickHomeReminder([oil, legal])?.target.type).toBe('legal_inspection')
  })

  it('法定項目以外は間隔に対する食い込みが大きい順', () => {
    // 1,000km 超過 / 間隔 5,000km = 0.2 のほうが
    // 1,000km 超過 / 間隔 40,000km = 0.025 より緊急
    const oil = distanceJudgement('overdue', 5000, -1000, 'oil_change')
    const belt = distanceJudgement('overdue', 40000, -1000, 'battery')
    expect(pickHomeReminder([belt, oil])?.target.type).toBe('oil_change')
    expect(overageRatio(oil)).toBeGreaterThan(overageRatio(belt))
  })

  it('soon では残りが少ない(食い込みが大きい)方を先に出す', () => {
    const near = distanceJudgement('soon', 5000, 50, 'oil_change')
    const far = distanceJudgement('soon', 5000, 480, 'battery')
    expect(pickHomeReminder([far, near])?.target.type).toBe('oil_change')
  })

  it('両方設定のときは食い込みが大きい方の軸でスコアを決める', () => {
    const j = judgement({
      status: 'overdue',
      nextDueOdo: 45000, // 間隔 5,000km
      remainingKm: -250, // 0.05
      nextDueDate: '2026-07-01',
      remainingDays: -18,
      lastRecord: { id: 'r', date: '2026-01-01', odo: 40000 },
    })
    // 期間側: 2026-01-01 → 2026-07-01 = 181日 / 18日超過 = 0.0994 が採用される
    expect(overageRatio(j)).toBeCloseTo(18 / 181, 4)
  })

  it('同率なら既定種別の表順で安定する', () => {
    const battery = distanceJudgement('soon', 5000, 100, 'battery')
    const oil = distanceJudgement('soon', 5000, 100, 'oil_change')
    expect(pickHomeReminder([battery, oil])?.target.type).toBe('oil_change')
    expect(compareHomePriority(oil, battery)).toBeLessThan(0)
  })

  it('比較関数は並び替えても結果が同じ(安定した全順序)', () => {
    const list = [
      distanceJudgement('soon', 5000, 100, 'oil_change'),
      dateJudgement('overdue', 24, -30, 'shaken'),
      distanceJudgement('overdue', 5000, -2000, 'oil_filter'),
    ]
    const asc = [...list].sort(compareHomePriority).map((j) => j.target.type)
    const desc = [...list].reverse().sort(compareHomePriority).map((j) => j.target.type)
    expect(asc).toEqual(desc)
    expect(asc[0]).toBe('shaken')
  })

  it('間隔は判定結果から逆算できる(距離・期間)', () => {
    const j = judgement({
      status: 'soon',
      nextDueOdo: 45000,
      remainingKm: 320,
      nextDueDate: '2026-07-01',
      remainingDays: 10,
      lastRecord: { id: 'r', date: '2026-01-01', odo: 40000 },
    })
    expect(judgementIntervalKm(j)).toBe(5000)
    expect(judgementIntervalDays(j)).toBe(181)
    const noBase = judgement({ status: 'unknown', reason: 'no_record' })
    expect(judgementIntervalKm(noBase)).toBeNull()
    expect(judgementIntervalDays(noBase)).toBeNull()
  })

  it('バー右端のラベルは1件なら「記録する」・2件以上なら「ほか◯件」', () => {
    expect(reminderBarActionLabel(1)).toBe('記録する')
    expect(reminderBarActionLabel(2)).toBe('ほか1件')
    expect(reminderBarActionLabel(5)).toBe('ほか4件')
  })
})

describe('S-10a の候補チップ', () => {
  it('車両タイプで候補が切り替わる', () => {
    expect(itemPresetsFor('car').map((p) => p.name)).toContain('タイミングベルト')
    expect(itemPresetsFor('motorcycle').map((p) => p.name)).toContain('チェーン給油・調整')
    expect(itemPresetsFor('motorcycle').map((p) => p.name)).not.toContain('ATF・CVTフルード')
  })

  it('候補には推奨間隔が入っている(距離だけ・期間だけ・両方)', () => {
    const car = itemPresetsFor('car')
    expect(car.find((p) => p.name === 'ベルト交換')).toMatchObject({
      intervalKm: 40000,
      intervalMonths: 48,
    })
    expect(car.find((p) => p.name === 'ブレーキパッド')?.intervalMonths).toBeUndefined()
    expect(car.find((p) => p.name === 'クーラント')?.intervalKm).toBeUndefined()
  })

  it('バイクのタイヤはフロント・リアに分かれ、リアの方が短い', () => {
    const bike = itemPresetsFor('motorcycle')
    const front = bike.find((p) => p.name === 'フロントタイヤ')
    const rear = bike.find((p) => p.name === 'リアタイヤ')
    // リアは駆動力を受けるぶん先に減る(1項目にまとめない理由そのもの)
    expect(rear!.intervalKm).toBeLessThan(front!.intervalKm!)
    // ゴムの劣化を拾うため、距離だけでなく期間も併せて持つ
    expect(front!.intervalMonths).toBe(60)
    expect(rear!.intervalMonths).toBe(60)
    expect(bike.map((p) => p.name)).not.toContain('タイヤ交換')
  })

  it('バイクのブレーキパッドは前後に分かれ、タイヤとは逆にフロントが先に減る', () => {
    const bike = itemPresetsFor('motorcycle')
    const front = bike.find((p) => p.name === 'フロントブレーキパッド')!
    const rear = bike.find((p) => p.name === 'リアブレーキパッド')!
    // フロントが制動力の多くを担うため、タイヤ(リアが先に減る)とは前後が逆になる
    expect(front.intervalKm).toBeLessThan(rear.intervalKm!)
    expect(bike.map((p) => p.name)).not.toContain('ブレーキパッド')
    // 車は分けない(4輪は4輪分を一度に替えるのが普通)
    expect(itemPresetsFor('car').map((p) => p.name)).toContain('ブレーキパッド')
  })

  it('スクーターの駆動系はベルトと同時交換する部品が揃っている', () => {
    const names = itemPresetsFor('motorcycle').map((p) => p.name)
    for (const name of ['ドライブベルト', 'ウエイトローラー', 'スライドピース']) {
      expect(names).toContain(name)
    }
    const bike = itemPresetsFor('motorcycle')
    const belt = bike.find((p) => p.name === 'ドライブベルト')!.intervalKm
    // 同時交換が基本なのでベルトと同じ間隔。プーリー本体は定期交換部品ではなく長め
    expect(bike.find((p) => p.name === 'ウエイトローラー')!.intervalKm).toBe(belt)
    expect(bike.find((p) => p.name === 'スライドピース')!.intervalKm).toBe(belt)
    expect(bike.find((p) => p.name === 'プーリー')!.intervalKm).toBeGreaterThan(belt!)
  })

  it('すでに同名の項目がある候補は出さない', () => {
    const names = availableItemPresets('car', ['ベルト交換', ' クーラント ']).map((p) => p.name)
    expect(names).not.toContain('ベルト交換')
    expect(names).not.toContain('クーラント')
    expect(names).toContain('ブレーキパッド')
  })

  it('既定種別でルールが無いものを先頭候補として返す(既定7項目ありならタイヤ交換だけ)', () => {
    const rules = [
      { maintenanceType: 'oil_change' as MaintenanceType },
      { maintenanceType: 'oil_filter' as MaintenanceType },
      { maintenanceType: 'tire_rotation' as MaintenanceType },
      { maintenanceType: 'shaken' as MaintenanceType },
      { maintenanceType: 'legal_inspection' as MaintenanceType },
      { maintenanceType: 'battery' as MaintenanceType },
      { maintenanceType: 'wiper' as MaintenanceType },
      { maintenanceType: 'other' as MaintenanceType, customItemId: 'item-1' },
    ]
    expect(availableBuiltinTargets(rules, 'car')).toEqual([
      { type: 'tire_change', name: 'タイヤ交換' },
    ])
  })

  it('既定種別にルールがあれば候補から消える・「その他」は候補にしない', () => {
    const all = availableBuiltinTargets([], 'car')
    expect(all.map((t) => t.type)).not.toContain('other')
    expect(all[0].type).toBe('oil_change')
    expect(
      availableBuiltinTargets([{ maintenanceType: 'tire_change' }], 'car').map((t) => t.type),
    ).not.toContain('tire_change')
  })

  it('バイクではタイヤ交換・ワイパー交換を候補に出さない(ローテーションは出す)', () => {
    const types = availableBuiltinTargets([], 'motorcycle').map((t) => t.type)
    expect(types).not.toContain('tire_change')
    expect(types).not.toContain('wiper')
    expect(types).toContain('tire_rotation')
    expect(types).toContain('oil_change')
  })

  it('バイクで既定ルール6件があれば先頭候補は出ない(車のタイヤ交換に相当する候補が無い)', () => {
    const rules = [
      { maintenanceType: 'oil_change' as MaintenanceType },
      { maintenanceType: 'oil_filter' as MaintenanceType },
      { maintenanceType: 'tire_rotation' as MaintenanceType },
      { maintenanceType: 'shaken' as MaintenanceType },
      { maintenanceType: 'legal_inspection' as MaintenanceType },
      { maintenanceType: 'battery' as MaintenanceType },
    ]
    expect(availableBuiltinTargets(rules, 'motorcycle')).toEqual([])
  })
})
